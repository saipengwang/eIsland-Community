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

/**
 * @file video.rs
 * @description 视频播放上岛：SMTC 优先、窗口标题回退的视频源检测与播放控制
 * @author 鸡哥
 */

use super::Media;
use crate::shared::Result;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, Manager};

/// 视频源轮询间隔（毫秒）：兼顾上/下岛响应速度与轮询开销
const POLL_INTERVAL_MS: u64 = 1_000;

/// 视频暂停多久后下岛（毫秒）
const PAUSE_EXIT_MS: u64 = 60 * 1_000;

type IconCache = HashMap<String, Option<String>>;

pub struct VideoMonitor {
    stopped: Arc<AtomicBool>,
    whitelist: Mutex<Vec<String>>,
    current: Mutex<Option<Value>>,
}

impl VideoMonitor {
    pub fn new() -> Self {
        Self {
            stopped: Arc::new(AtomicBool::new(false)),
            whitelist: Mutex::new(Vec::new()),
            current: Mutex::new(None),
        }
    }

    pub fn whitelist(&self) -> Vec<String> {
        self.whitelist.lock().unwrap().clone()
    }

    pub fn set_whitelist(&self, list: Vec<String>) {
        *self.whitelist.lock().unwrap() = list;
    }

    pub fn current(&self) -> Option<Value> {
        self.current.lock().unwrap().clone()
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
    }

    /// 启动视频源轮询线程：SMTC 优先，窗口标题回退，仅在视频源变化时推送事件。
    /// 暂停超过 PAUSE_EXIT_MS 后推送空源（下岛），恢复播放自动重新上岛。
    pub fn start(self: &Arc<Self>, app: &AppHandle, media: Arc<Media>) {
        let monitor = self.clone();
        let app = app.clone();
        let stopped = self.stopped.clone();
        let spawn = std::thread::Builder::new()
            .name("video-monitor".into())
            .spawn(move || {
                let mut icons: IconCache = HashMap::new();
                // 预热白名单进程图标：首次上岛时图标解析（sysinfo 刷新 + exe 图标提取）实测
                // 可拖慢 1-2s，提前在循环外完成，保证首次最小化即秒上岛
                for name in &monitor.whitelist() {
                    let _ = icon_for(name, &mut icons);
                }
                let mut last_payload: Option<Option<Value>> = None;
                let mut paused_since: Option<std::time::Instant> = None;
                let mut ticks: u32 = 0;
                while !stopped.load(Ordering::Acquire) {
                    let whitelist = monitor.whitelist();
                    let resolved = if whitelist.is_empty() {
                        None
                    } else {
                        resolve(&whitelist, &media, &mut icons)
                    };
                    let payload = {
                        let now = std::time::Instant::now();
                        let (pushed, next_paused) = pause_policy(resolved, paused_since, now, std::time::Duration::from_millis(PAUSE_EXIT_MS));
                        paused_since = next_paused;
                        pushed
                    };
                    {
                        *monitor.current.lock().unwrap() = payload.clone();
                    }
                    // 变化时立即推送；无变化时每 60 个周期（约 60s）重推一次兜底，
                    // 防前端错过事件后状态丢失，同时消除每秒一次的无条件广播（M-11）。
                    if last_payload.as_ref() != Some(&payload) || ticks % 60 == 0 {
                        let _ = app.emit(
                            "eisland-ipc",
                            json!({"channel":"video:info","args":[payload.clone()]}),
                        );
                        last_payload = Some(payload);
                    }
                    ticks = ticks.wrapping_add(1);
                    std::thread::sleep(std::time::Duration::from_millis(POLL_INTERVAL_MS));
                }
            });
        if let Err(error) = spawn {
            eprintln!("[video] monitor spawn failed: {error}");
        }
    }
}

/// 暂停下岛策略：视频源存在但处于暂停时，暂停持续超过 timeout 即返回 None（下岛）。
/// 首个暂停 tick 保持上岛；恢复播放或源重新出现时重置计时。
/// 返回 (应推送的 payload, 暂停起始时刻)。
fn pause_policy(
    resolved: Option<Value>,
    paused_since: Option<std::time::Instant>,
    now: std::time::Instant,
    timeout: std::time::Duration,
) -> (Option<Value>, Option<std::time::Instant>) {
    match resolved {
        Some(value) if value["isPlaying"] == false => {
            let since = paused_since.unwrap_or(now);
            let payload = if now.duration_since(since) >= timeout { None } else { Some(value) };
            (payload, Some(since))
        }
        Some(value) => (Some(value), None),
        None => (None, None),
    }
}

/// 白名单子串匹配（与歌曲白名单规则一致，不区分大小写）
fn allowed(whitelist: &[String], id: &str) -> bool {
    whitelist
        .iter()
        .any(|s| !s.is_empty() && id.to_lowercase().contains(&s.to_lowercase()))
}

fn titled(session: &Value) -> bool {
    session["media"]["title"]
        .as_str()
        .is_some_and(|title| !title.is_empty())
}

/// 解析当前视频源：SMTC 会话优先，其次白名单进程的最小化窗口。
/// 仅当白名单进程存在最小化窗口时才返回源（视频软件前台可见时不上岛，最小化后才上岛）。
/// SMTC 源图标解析失败时借用窗口源图标（同一白名单软件的进程图标）。
fn resolve(whitelist: &[String], media: &Media, icons: &mut IconCache) -> Option<Value> {
    let scan = scan_windows(whitelist, icons);
    let mut smtc = smtc_source(whitelist, media, icons, &scan.minimized);
    if let Some(payload) = smtc.as_mut() {
        if payload["iconDataUrl"].is_null() {
            if let Some(icon) = scan.source.as_ref().and_then(|w| w["iconDataUrl"].as_str()) {
                payload["iconDataUrl"] = json!(icon);
            }
        }
        return smtc;
    }
    let mut source = scan.source?;
    // 窗口源默认恒为播放中；同进程存在 SMTC 会话（即使无标题被上方过滤）时
    // 借用其真实播放状态，让暂停下岛计时对窗口源同样生效。
    #[cfg(windows)]
    if let Some(api) = media.api.lock().unwrap().clone() {
        if let Some(playing) = smtc_playing_for(source["sourceAppId"].as_str().unwrap_or(""), &api.snapshot()) {
            source["isPlaying"] = json!(playing);
        }
    }
    Some(source)
}

/// 按进程名互相包含匹配 SMTC 会话（与最小化门槛同一匹配规则），返回其播放状态。
#[cfg(windows)]
fn smtc_playing_for(exe: &str, snapshots: &[Value]) -> Option<bool> {
    let exe = exe.trim().trim_end_matches(".exe").to_lowercase();
    if exe.is_empty() {
        return None;
    }
    snapshots.iter().find_map(|session| {
        let id = session["sourceAppId"].as_str()?.trim().trim_end_matches(".exe").to_lowercase();
        if id.is_empty() {
            return None;
        }
        (id.contains(&exe) || exe.contains(&id)).then(|| super::state::playing(session))
    })
}

/// 从 SMTC 会话中选择白名单内的视频源（播放中的优先）。
/// 需要该源进程存在最小化窗口（minimized）才接管，与窗口源保持同一上岛门槛。
fn smtc_source(
    whitelist: &[String],
    media: &Media,
    icons: &mut IconCache,
    minimized: &[String],
) -> Option<Value> {
    #[cfg(windows)]
    {
        let api = media.api.lock().unwrap().clone()?;
        let snapshots = api.snapshot();
        let best = snapshots
            .iter()
            .filter(|session| {
                titled(session)
                    && session["sourceAppId"]
                        .as_str()
                        .is_some_and(|id| allowed(whitelist, id))
            })
            .max_by_key(|session| {
                (
                    super::state::playing(session),
                    session["sourceAppId"].as_str().unwrap_or(""),
                )
            })?;
        let id = best["sourceAppId"].as_str().unwrap_or_default().to_owned();
        // 视频软件窗口未最小化（前台可见）时不上岛；最小化后才接管
        let id_lower = id.to_lowercase();
        let takes_over = minimized
            .iter()
            .any(|exe| id_lower.contains(exe.as_str()) || exe.contains(&id_lower));
        if !takes_over {
            return None;
        }
        Some(json!({
            "title": best["media"]["title"].as_str().unwrap_or(""),
            "sourceAppId": id,
            "sourceType": "smtc",
            "isPlaying": super::state::playing(best),
            "iconDataUrl": icon_for(&id, icons),
        }))
    }
    #[cfg(not(windows))]
    {
        let _ = (whitelist, media, icons, minimized);
        None
    }
}

/// 一次窗口扫描的结果：窗口源 payload + 白名单内最小化进程集合（供 SMTC 门槛使用）
struct WindowScan {
    source: Option<Value>,
    minimized: Vec<String>,
}

/// 单次枚举系统最小化窗口：窗口源与 SMTC 门槛共用一次 sysinfo/xcap 扫描，
/// 避免两条路径各扫一遍的开销。视频软件前台可见时不产出任何源。
#[cfg(windows)]
fn scan_windows(whitelist: &[String], icons: &mut IconCache) -> WindowScan {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut scan = WindowScan {
        source: None,
        minimized: Vec::new(),
    };
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet),
    );
    let windows = match xcap::Window::all() {
        Ok(windows) => windows,
        Err(_) => return scan,
    };
    for window in windows {
        if !window.is_minimized().unwrap_or(false) {
            continue;
        }
        let pid = window.pid().unwrap_or(0);
        let Some(process) = system.process(sysinfo::Pid::from_u32(pid)) else {
            continue;
        };
        let exe_name = process.name().to_string_lossy().to_string();
        if !allowed(whitelist, &exe_name) {
            continue;
        }
        scan.minimized.push(exe_name.to_lowercase());
        if scan.source.is_some() {
            continue;
        }
        let title = window.title().unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let app_name = window.app_name().unwrap_or_default();
        let clean = clean_title(&title, &app_name);
        if clean.is_empty() {
            continue;
        }
        let icon = icon_for(&exe_name, icons);
        scan.source = Some(json!({
            "title": clean,
            "sourceAppId": exe_name,
            "sourceType": "window",
            "isPlaying": true,
            "iconDataUrl": icon,
        }));
    }
    scan
}

#[cfg(not(windows))]
fn scan_windows(_whitelist: &[String], _icons: &mut IconCache) -> WindowScan {
    WindowScan {
        source: None,
        minimized: Vec::new(),
    }
}

/// 去掉窗口标题尾部的「 - 应用名」后缀，得到更接近视频名的标题
fn clean_title(title: &str, app_name: &str) -> String {
    let trimmed = title.trim();
    let app = app_name.trim();
    if !app.is_empty() {
        for suffix in [app.to_owned(), app.trim_end_matches(".exe").to_owned()] {
            if !suffix.is_empty() {
                for sep in [" - ", " – ", " — "] {
                    if let Some(stripped) = trimmed.strip_suffix(&format!("{sep}{suffix}")) {
                        return stripped.trim().to_owned();
                    }
                }
            }
        }
    }
    trimmed.to_owned()
}

/// 按进程名解析图标（data URL），结果缓存。
/// 缓存键统一小写并去掉 .exe 后缀，保证预热与运行时命中同一条目。
fn icon_for(name: &str, icons: &mut IconCache) -> Option<String> {
    let key = name.trim().trim_end_matches(".exe").to_lowercase();
    if let Some(cached) = icons.get(&key) {
        return cached.clone();
    }
    let icon = process_icon(&key);
    icons.insert(key, icon.clone());
    icon
}

#[cfg(windows)]
fn process_icon(name: &str) -> Option<String> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet),
    );
    let target = name.trim().trim_end_matches(".exe").to_lowercase();
    if target.is_empty() {
        return None;
    }
    let exe = system.processes().values().find_map(|process| {
        let pname = process
            .name()
            .to_string_lossy()
            .trim_end_matches(".exe")
            .to_lowercase();
        (pname == target || pname.contains(&target) || target.contains(&pname))
            .then(|| process.exe().map(|path| path.to_path_buf()))
            .flatten()
    })?;
    let value = crate::features::system::file_icon(&exe).ok()?;
    value
        .as_str()
        .map(|base64| format!("data:image/png;base64,{base64}"))
}

#[cfg(not(windows))]
fn process_icon(_name: &str) -> Option<String> {
    None
}

/// 播放/暂停当前视频：SMTC 源精确控制该会话，窗口源回退为系统媒体键。
pub async fn play_pause(app: &AppHandle) -> Value {
    let current = app.state::<Arc<Media>>().video.current();
    let Some(source) = current else {
        return json!({"success":false,"error":"No active video source"});
    };
    match source["sourceType"].as_str() {
        #[cfg(windows)]
        Some("smtc") => {
            let source_id = source["sourceAppId"].as_str().unwrap_or_default().to_owned();
            let media = app.state::<Arc<Media>>().inner().clone();
            let Some(api) = media.api.lock().unwrap().clone() else {
                return json!({"success":false,"error":"SMTC is not ready"});
            };
            let name = if source["isPlaying"] == true {
                "pause"
            } else {
                "play"
            };
            let name = name.to_owned();
            match tauri::async_runtime::spawn_blocking(move || api.command(&source_id, &name, None))
                .await
            {
                Ok(Ok(())) => json!({"success":true,"error":null}),
                Ok(Err(error)) => json!({"success":false,"error":error}),
                Err(error) => json!({"success":false,"error":error.to_string()}),
            }
        }
        _ => match send_media_play_pause() {
            Ok(()) => json!({"success":true,"error":null}),
            Err(error) => json!({"success":false,"error":error}),
        },
    }
}

/// 发送系统级播放/暂停媒体键（窗口源回退控制方式）
#[cfg(windows)]
fn send_media_play_pause() -> Result<()> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{keybd_event, VK_MEDIA_PLAY_PAUSE};
    unsafe {
        keybd_event(VK_MEDIA_PLAY_PAUSE as u8, 0, 0, 0);
        keybd_event(VK_MEDIA_PLAY_PAUSE as u8, 0, 2, 0);
    }
    Ok(())
}

#[cfg(not(windows))]
fn send_media_play_pause() -> Result<()> {
    Err("Media key is available only on Windows".into())
}

/// 设置页「获取播放进程」：返回 SMTC 会话与带窗口进程的合并列表。
pub fn detect_processes(app: &AppHandle) -> Value {
    let _ = app;
    let mut sources: Vec<Value> = Vec::new();
    #[cfg(windows)]
    {
        use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
        let mut icons: IconCache = HashMap::new();
        // SMTC 会话（含无窗口的 UWP/浏览器媒体会话）
        let media = app.state::<Arc<Media>>().inner().clone();
        if let Some(api) = media.api.lock().unwrap().clone() {
            for session in api.snapshot() {
                let Some(id) = session["sourceAppId"].as_str() else {
                    continue;
                };
                let icon = icon_for(id, &mut icons);
                sources.push(json!({
                    "sourceAppId": id,
                    "sourceType": "smtc",
                    "isPlaying": super::state::playing(&session),
                    "hasTitle": titled(&session),
                    "iconDataUrl": icon,
                }));
            }
        }
        // 带可见窗口的进程（覆盖 PotPlayer 等不暴露 SMTC 的播放器）
        let mut system = System::new();
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet),
        );
        if let Ok(windows) = xcap::Window::all() {
            let mut seen = std::collections::BTreeSet::new();
            for window in windows {
                let title = window.title().unwrap_or_default();
                if title.is_empty() {
                    continue;
                }
                let pid = window.pid().unwrap_or(0);
                let Some(process) = system.process(sysinfo::Pid::from_u32(pid)) else {
                    continue;
                };
                let exe_name = process.name().to_string_lossy().to_string();
                if !seen.insert(exe_name.clone()) {
                    continue;
                }
                let icon = icon_for(&exe_name, &mut icons);
                sources.push(json!({
                    "sourceAppId": exe_name,
                    "sourceType": "window",
                    "isPlaying": true,
                    "hasTitle": true,
                    "iconDataUrl": icon,
                }));
            }
        }
    }
    json!({"ok": !sources.is_empty(), "sources": sources, "message": ""})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitelist_matches_substring_case_insensitive() {
        let whitelist = vec!["PotPlayer".to_owned()];
        assert!(allowed(&whitelist, "PotPlayer.exe"));
        assert!(allowed(&whitelist, "potplayer64.exe"));
        assert!(!allowed(&whitelist, "chrome.exe"));
        assert!(!allowed(&["".to_owned()], "chrome.exe"));
    }

    #[test]
    fn clean_title_strips_app_suffix() {
        assert_eq!(clean_title("电影名 - PotPlayer", "PotPlayer"), "电影名");
        assert_eq!(
            clean_title("视频标题 - 个人资料 - Microsoft Edge", "Microsoft Edge"),
            "视频标题 - 个人资料"
        );
        assert_eq!(clean_title("电影名 – PotPlayer", "PotPlayer"), "电影名");
        assert_eq!(clean_title("电影名", "PotPlayer"), "电影名");
        assert_eq!(clean_title("电影名 - PotPlayer.exe", "PotPlayer.exe"), "电影名");
    }

    #[test]
    fn titled_requires_non_empty_media_title() {
        assert!(titled(&json!({"media":{"title":"Video"}})));
        assert!(!titled(&json!({"media":{"title":""}})));
        assert!(!titled(&json!({"media":{}})));
    }

    #[cfg(windows)]
    #[test]
    fn window_source_borrows_smtc_playing_state() {
        let snapshots = vec![
            json!({"sourceAppId": "Douyin.exe", "playback": {"playbackStatus": 5}}),
            json!({"sourceAppId": "chrome.exe", "playback": {"playbackStatus": 4}}),
        ];
        // 无标题的暂停会话也能被窗口源借用（playbackStatus 4=播放，其余=暂停）
        assert_eq!(smtc_playing_for("douyin.exe", &snapshots), Some(false));
        assert_eq!(smtc_playing_for("CHROME.EXE", &snapshots), Some(true));
        assert_eq!(smtc_playing_for("potplayer64.exe", &snapshots), None);
        assert_eq!(smtc_playing_for("", &snapshots), None);
        assert_eq!(smtc_playing_for("douyin.exe", &[]), None);
    }

    #[test]
    fn pause_exit_threshold_is_one_minute() {
        // 守护断言：防止暂停下岛阈值被误改回 5 分钟
        assert_eq!(PAUSE_EXIT_MS, 60_000);
    }

    #[test]
    fn pause_policy_keeps_island_on_first_pause_tick() {
        let paused = json!({"isPlaying": false});
        let now = std::time::Instant::now();
        let (payload, since) = pause_policy(Some(paused), None, now, std::time::Duration::from_secs(60));
        assert!(payload.is_some());
        assert!(since.is_some());
    }

    #[test]
    fn pause_policy_exits_after_timeout() {
        let paused = json!({"isPlaying": false});
        let now = std::time::Instant::now();
        let (_, since) = pause_policy(Some(paused.clone()), None, now, std::time::Duration::from_secs(60));
        // 暂停 59 秒：仍在岛上
        let (payload, _) = pause_policy(
            Some(paused.clone()),
            since,
            now + std::time::Duration::from_secs(59),
            std::time::Duration::from_secs(60),
        );
        assert!(payload.is_some());
        // 暂停满 1 分钟：下岛
        let (payload, since) = pause_policy(
            Some(paused),
            since,
            now + std::time::Duration::from_secs(60),
            std::time::Duration::from_secs(60),
        );
        assert!(payload.is_none());
        assert!(since.is_some());
    }

    #[test]
    fn pause_policy_resets_on_play_resume() {
        let paused = json!({"isPlaying": false});
        let now = std::time::Instant::now();
        let (_, since) = pause_policy(Some(paused), None, now, std::time::Duration::from_secs(60));
        // 超时下岛后恢复播放：重新上岛并清空暂停计时
        let playing = json!({"isPlaying": true});
        let (payload, since) = pause_policy(
            Some(playing),
            since,
            now + std::time::Duration::from_secs(120),
            std::time::Duration::from_secs(60),
        );
        assert!(payload.is_some());
        assert!(since.is_none());
    }

    #[test]
    fn pause_policy_resets_when_source_disappears() {
        let now = std::time::Instant::now();
        let (_, since) = pause_policy(
            Some(json!({"isPlaying": false})),
            None,
            now,
            std::time::Duration::from_secs(60),
        );
        let (payload, since) = pause_policy(None, since, now, std::time::Duration::from_secs(60));
        assert!(payload.is_none());
        assert!(since.is_none());
    }
}
