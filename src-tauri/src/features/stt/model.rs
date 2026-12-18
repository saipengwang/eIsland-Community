/*
 * eIsland - A sleek, Apple Dynamic Island inspired floating widget for Windows, built with Electron.
 * https://github.com/JNTMTMTM/eIsland
 *
 * Copyright (C) 2026 JNTMTMTM
 * Copyright (C) 2026 pyisland.com
 *
 * Original author: JNTMTMTM[](https://github.com/JNTMTMTM)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 */

//! 本地离线语音模型管理：下载 vosk 中文模型压缩包，解压后重打包为
//! tar.gz 归档，经固定端点的本地 HTTP 服务提供给前端 vosk WASM 加载。
//!
//! 不走 WebView2 自定义 URI 协议：自定义协议无法把大响应体送达渲染层
//! （几字节探测正常、40MB 响应 fetch 只拿到 Failed to fetch），而本地
//! HTTP 服务是应用内已验证的大文件通道（与壁纸视频同一套 Range 流式机制）。
//! 固定端点让 URL 跨重启稳定，vosk 的 IndexedDB 模型缓存得以命中。
//!
//! 下载源为 vosk 官方固定模型 URL，不含任意下载面；进度事件通过
//! `stt:model:event` 通道推送给触发下载的窗口。

use crate::infrastructure::http::byte_range;
use crate::shared::Result;
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
};
use tauri::{AppHandle, Emitter, Manager};
use tiny_http::{Header, Response as TinyResponse, StatusCode};

/// vosk 官方中文小模型（约 40MB，zip 格式，顶层目录为 vosk-model-small-cn-0.22/）。
const MODEL_URL: &str = "https://alphacephei.com/vosk/models/vosk-model-small-cn-0.22.zip";
/// 模型文件在应用数据目录下的子目录名。
const MODEL_DIR: &str = "stt-models";
/// 重打包后的模型归档文件名（前端 WASM 通过签名 URL 加载）。
const ARCHIVE_NAME: &str = "model.tar.gz";
/// 下载与解压的字节上限，防止异常响应撑爆磁盘。
const DOWNLOAD_LIMIT: u64 = 200 * 1024 * 1024;
/// zip 解压条目上限（模型约 20 个文件）。
const ENTRY_LIMIT: usize = 512;

/// 模型管理状态：phase ∈ missing / downloading / ready / error。
struct ModelState {
    phase: &'static str,
    progress: u32,
    message: String,
}

static STATE: Mutex<ModelState> = Mutex::new(ModelState {
    phase: "missing",
    progress: 0,
    message: String::new(),
});
/// 下载任务并发闸门：同一时间最多一个下载任务。
static DOWNLOADING: AtomicBool = AtomicBool::new(false);

/// 下载任务闸门守卫：任务结束（含 panic 展开）时自动复位 DOWNLOADING。
struct DownloadGate;

impl Drop for DownloadGate {
    fn drop(&mut self) {
        DOWNLOADING.store(false, Ordering::SeqCst);
    }
}

/// 当前模型状态快照（进度百分比与错误信息）。
pub fn status(app: &AppHandle) -> Value {
    let state = STATE.lock().unwrap();
    if state.phase != "downloading" && archive_path(app).is_some_and(|path| path.is_file()) {
        return json!({"phase": "ready", "progress": 100, "message": ""});
    }
    json!({
        "phase": state.phase,
        "progress": state.progress,
        "message": state.message,
    })
}

/// 模型归档文件路径（存在且为文件时返回）。
fn archive_path(app: &AppHandle) -> Option<PathBuf> {
    let path = model_dir(app)?.join(ARCHIVE_NAME);
    path.is_file().then_some(path)
}

/// 模型存储目录（应用数据目录下的 stt-models）；应用数据目录不可用时返回 None。
fn model_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(MODEL_DIR))
}

/// 触发模型下载与重打包。已有归档或正在下载时直接返回，不重复执行。
pub async fn download(app: &AppHandle, owner: &str) -> Result<Value> {
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        return Ok(json!({"started": false, "reason": "already-downloading"}));
    }
    if archive_path(app).is_some() {
        DOWNLOADING.store(false, Ordering::SeqCst);
        set_state("ready", 100, "");
        emit_state(app, owner);
        return Ok(json!({"started": false, "reason": "already-ready"}));
    }
    set_state("downloading", 0, "");
    emit_state(app, owner);
    let app = app.clone();
    let owner = owner.to_owned();
    tauri::async_runtime::spawn(async move {
        // 守卫持有期间闸门保持占用；任务正常结束或 panic 展开时都会复位
        let _gate = DownloadGate;
        let result = run_download(&app, &owner).await;
        match result {
            Ok(()) => set_state("ready", 100, ""),
            Err(error) => set_state("error", 0, &error),
        }
        emit_state(&app, &owner);
    });
    Ok(json!({"started": true}))
}

/// 模型归档本地服务的固定端口。端点 URL 跨重启稳定，使 vosk WASM 的
/// IndexedDB 模型缓存（extracted.ok 标记）可以跨重启命中，避免重复解压；
/// 端口被占用时回退随机端口（URL 失去稳定性，功能不受影响）。
const MODEL_SERVER_PORT: u16 = 17862;

struct ModelServer {
    base: String,
}
static MODEL_SERVER: OnceLock<Result<ModelServer>> = OnceLock::new();

/// 模型归档的本地 HTTP 端点（归档地址 + 链路探测地址）。
pub fn archive_url(app: &AppHandle) -> Result<Value> {
    let server = MODEL_SERVER
        .get_or_init(|| start_model_server(app))
        .as_ref()
        .map_err(Clone::clone)?;
    Ok(json!({
        "url": format!("{}model.tar.gz", server.base),
        "ping": format!("{}ping", server.base),
    }))
}

/// 启动模型归档 HTTP 服务（固定端点，线程池处理请求）。
fn start_model_server(app: &AppHandle) -> Result<ModelServer> {
    let dir = model_dir(app).ok_or("模型目录不可用")?;
    let archive = dir.join(ARCHIVE_NAME);
    let server = Arc::new(
        tiny_http::Server::http(("127.0.0.1", MODEL_SERVER_PORT))
            .or_else(|_| tiny_http::Server::http("127.0.0.1:0"))
            .map_err(|e| e.to_string())?,
    );
    let base = format!("http://{}/", server.server_addr());
    for index in 0..4 {
        let server = server.clone();
        let archive = archive.clone();
        std::thread::Builder::new()
            .name(format!("stt-model-server-{index}"))
            .spawn(move || {
                while let Ok(request) = server.recv() {
                    serve_model_request(request, &archive);
                }
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(ModelServer { base })
}

fn serve_model_request(request: tiny_http::Request, archive: &Path) {
    let url = request.url().to_string();
    let path = url.split('?').next().unwrap_or(url.as_str());
    // dev 诊断日志：确认前端/worker 请求真的到达模型服务
    #[cfg(debug_assertions)]
    eprintln!("[stt-model] {} {}", request.method(), path);
    match path {
        // 快速探测端点：几字节返回，用于验证模型服务链路是否通畅。
        "/ping" => {
            let mut response = TinyResponse::from_string("pong");
            for value in [
                header("Content-Type", "text/plain; charset=utf-8"),
                header("Access-Control-Allow-Origin", "*"),
            ] {
                if let Some(value) = value {
                    response.add_header(value);
                }
            }
            let _ = request.respond(response);
        }
        "/model.tar.gz" => serve_model_archive(request, archive),
        _ => {
            let _ = request.respond(TinyResponse::empty(404));
        }
    }
}

/// 以 Range 流式响应模型归档（与本地资产服务同一套机制，供 vosk worker 边下边写）。
fn serve_model_archive(request: tiny_http::Request, path: &Path) {
    let Ok(mut file) = fs::File::open(path) else {
        let _ = request.respond(TinyResponse::empty(404));
        return;
    };
    let Ok(info) = file.metadata() else {
        let _ = request.respond(TinyResponse::empty(404));
        return;
    };
    if !info.is_file() {
        let _ = request.respond(TinyResponse::empty(404));
        return;
    }
    let total = info.len();
    let range = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Range"))
        .map(|h| h.value.as_str());
    let Ok((start, end, status)) = byte_range(range, total) else {
        let mut response = TinyResponse::empty(416);
        if let Some(value) = header("Content-Range", format!("bytes */{total}")) {
            response.add_header(value);
        }
        let _ = request.respond(response);
        return;
    };
    let length = if total == 0 { 0 } else { end - start + 1 };
    let _ = file.seek(SeekFrom::Start(start));
    let mut headers = vec![
        header("Content-Type", "application/gzip"),
        header("Accept-Ranges", "bytes"),
        header("Access-Control-Allow-Origin", "*"),
        header(
            "Access-Control-Expose-Headers",
            "Content-Range,Content-Length,Accept-Ranges",
        ),
    ];
    if status == 206 {
        headers.push(header("Content-Range", format!("bytes {start}-{end}/{total}")));
    }
    let _ = request.respond(TinyResponse::new(
        StatusCode(status),
        headers.into_iter().flatten().collect(),
        file.take(length),
        usize::try_from(length).ok(),
        None,
    ));
}

fn header(name: &'static str, value: impl AsRef<[u8]>) -> Option<Header> {
    Header::from_bytes(name.as_bytes(), value.as_ref()).ok()
}

fn set_state(phase: &'static str, progress: u32, message: &str) {
    let mut state = STATE.lock().unwrap();
    state.phase = phase;
    state.progress = progress;
    state.message = message.to_owned();
}

fn emit_state(app: &AppHandle, owner: &str) {
    let Some(window) = app.get_webview_window(owner) else {
        return;
    };
    let _ = window.emit(
        "eisland-ipc",
        json!({"channel": "stt:model:event", "args": [status(app)]}),
    );
}

/// 执行下载：zip 下载 → 解压 → 剥离顶层目录重打包 tar.gz → 清理中间文件。
async fn run_download(app: &AppHandle, owner: &str) -> Result<()> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(MODEL_DIR);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let archive = dir.join(ARCHIVE_NAME);
    let zip = dir.join(format!(
        ".model-download-{}.zip",
        uuid::Uuid::new_v4().simple()
    ));
    let extracted = dir.join(format!(
        ".model-extract-{}",
        uuid::Uuid::new_v4().simple()
    ));

    let result = async {
        download_zip(&zip, app, owner).await?;
        crate::infrastructure::archive::extract(
            &zip,
            &extracted,
            false,
            crate::infrastructure::archive::Limits {
                entries: ENTRY_LIMIT,
                bytes: DOWNLOAD_LIMIT,
            },
        )?;
        pack_tar_gz(&extracted, &archive)?;
        Ok(())
    }
    .await;
    let _ = fs::remove_file(&zip);
    let _ = fs::remove_dir_all(&extracted);
    if result.is_err() {
        let _ = fs::remove_file(&archive);
    }
    result
}

/// 流式下载模型 zip，按下载进度推送事件（节流至百分比变化）。
async fn download_zip(target: &Path, app: &AppHandle, owner: &str) -> Result<()> {
    let response = reqwest::get(MODEL_URL)
        .await
        .map_err(|e| format!("下载模型失败：{e}"))?;
    if !response.status().is_success() {
        return Err(format!("下载模型失败：HTTP {}", response.status()));
    }
    let total = response.content_length().unwrap_or(0);
    let mut file = File::create(target).map_err(|e| e.to_string())?;
    let mut received = 0u64;
    let mut reported = 0u32;
    let mut response = response;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("下载模型中断：{e}"))?
    {
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        if received > DOWNLOAD_LIMIT {
            return Err("模型下载超出大小限制".into());
        }
        if total > 0 {
            let progress = ((received as f64 / total as f64) * 60.0) as u32;
            if progress > reported {
                reported = progress;
                set_state("downloading", progress.min(60), "");
                emit_state(app, owner);
            }
        }
    }
    file.sync_all().map_err(|e| e.to_string())?;
    if received == 0 {
        return Err("下载模型失败：响应为空".into());
    }
    Ok(())
}

/// 将解压后的模型目录重打包为 tar.gz。
///
/// vosk-browser 的 WASM 解压归档时固定剥离一层顶层目录
/// （`extract(stripFirstComponent=true)`），随后在解压目标路径直接创建
/// Model，因此必须保留 vosk 官方 zip 的顶层模型目录作为归档首层。
fn pack_tar_gz(source: &Path, destination: &Path) -> Result<()> {
    let mut files: Vec<PathBuf> = walkdir::WalkDir::new(source)
        .follow_links(false)
        .into_iter()
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|entry| entry.file_type().is_file())
        .map(|entry| entry.into_path())
        .collect();
    files.sort();
    if files.is_empty() {
        return Err("模型目录为空".into());
    }
    let parent = destination.parent().ok_or("缺少归档目标父目录")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let staged = parent.join(format!(
        ".model-pack-{}.tar.gz",
        uuid::Uuid::new_v4().simple()
    ));
    let result = (|| {
        let file = File::create(&staged).map_err(|e| e.to_string())?;
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        // 与 GNU tar 布局对齐：显式写入各级目录条目（含顶层模型目录），
        // 保证父目录条目先于子条目出现。缺目录条目时 vosk WASM 的
        // libarchive 会隐式建目录，在 emscripten MEMFS 上留下 readdir
        // 可见但 stat 失败的不一致节点，导致模型缓存持久化 ENOENT。
        let mut items: Vec<(PathBuf, bool)> = Vec::new();
        for path in &files {
            let relative = path
                .strip_prefix(source)
                .map_err(|e| e.to_string())?
                .to_path_buf();
            if relative.as_os_str().is_empty() {
                return Err("无效的模型归档条目".into());
            }
            let mut current = relative.as_path();
            while let Some(parent) = current.parent() {
                if parent.as_os_str().is_empty() {
                    break;
                }
                items.push((parent.to_path_buf(), true));
                current = parent;
            }
            items.push((relative, false));
        }
        items.sort();
        items.dedup();
        for (relative, is_dir) in &items {
            if *is_dir {
                let mut header = tar::Header::new_ustar();
                let mut dir_name = relative.to_string_lossy().into_owned();
                dir_name.push('/');
                header.set_path(&dir_name).map_err(|e| e.to_string())?;
                header.set_entry_type(tar::EntryType::Directory);
                header.set_size(0);
                header.set_mode(0o755);
                header.set_cksum();
                builder
                    .append(&header, std::io::empty())
                    .map_err(|e| e.to_string())?;
                continue;
            }
            let metadata = fs::metadata(source.join(relative)).map_err(|e| e.to_string())?;
            let mut header = tar::Header::new_ustar();
            header.set_size(metadata.len());
            header.set_mode(0o644);
            header.set_cksum();
            let data = File::open(source.join(relative)).map_err(|e| e.to_string())?;
            builder
                .append_data(&mut header, relative, data)
                .map_err(|e| e.to_string())?;
        }
        let encoder = builder.into_inner().map_err(|e| e.to_string())?;
        let output = encoder.finish().map_err(|e| e.to_string())?;
        output.sync_all().map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_ok() {
        fs::rename(&staged, destination).map_err(|e| e.to_string())?;
    } else {
        let _ = fs::remove_file(&staged);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_gate_releases_flag_on_drop() {
        DOWNLOADING.store(true, Ordering::SeqCst);
        {
            let _gate = DownloadGate;
            assert!(DOWNLOADING.load(Ordering::SeqCst));
        }
        // 守卫释放后闸门必须复位，否则后续下载会被永久拒绝
        assert!(!DOWNLOADING.load(Ordering::SeqCst));
    }

    #[test]
    fn pack_keeps_top_level_directory_for_vosk_extractor() {
        // vosk WASM 解压时剥离一层顶层目录，因此归档必须保留模型目录首层；
        // 同时需带显式目录条目（GNU tar 布局），父目录条目先于子条目出现。
        // 真实流程中 source 为解压父目录，relative 自动携带顶层模型目录名。
        let fixture = std::env::temp_dir().join(format!(
            "eisland-stt-pack-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let model = fixture.join("extracted").join("vosk-model-small-cn-0.22");
        fs::create_dir_all(model.join("am")).unwrap();
        fs::create_dir_all(model.join("conf")).unwrap();
        fs::write(model.join("conf/model.conf"), b"beams").unwrap();
        fs::write(model.join("am/final.mdl"), b"payload").unwrap();
        let destination = fixture.join("model.tar.gz");
        pack_tar_gz(&fixture.join("extracted"), &destination).unwrap();
        let file = File::open(&destination).unwrap();
        let mut decoder = flate2::read::GzDecoder::new(file);
        let mut archive = tar::Archive::new(&mut decoder);
        let entries = archive
            .entries()
            .unwrap()
            .map(|entry| {
                let entry = entry.unwrap();
                (
                    entry.path().unwrap().to_string_lossy().to_string(),
                    entry.header().entry_type(),
                )
            })
            .collect::<Vec<_>>();
        let names = entries
            .iter()
            .map(|(name, _)| name.trim_end_matches('/').to_string())
            .collect::<Vec<_>>();
        assert_eq!(
            names,
            [
                "vosk-model-small-cn-0.22",
                "vosk-model-small-cn-0.22/am",
                "vosk-model-small-cn-0.22/am/final.mdl",
                "vosk-model-small-cn-0.22/conf",
                "vosk-model-small-cn-0.22/conf/model.conf"
            ]
        );
        // 目录条目必须是目录类型，且父目录条目先于子条目（排序即保证）
        assert_eq!(entries[0].1, tar::EntryType::Directory);
        assert_eq!(entries[1].1, tar::EntryType::Directory);
        assert_eq!(entries[3].1, tar::EntryType::Directory);
        let _ = fs::remove_dir_all(&fixture);
    }
}
