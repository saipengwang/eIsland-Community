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

//! Trae IDE 会话监控：增量 tail renderer.log 明文事件流，并从 workspaceStorage
//! 的 state.vscdb 会话索引补全 agent 类型与模型信息。
//! Trae 的对话正文与标题存储在 SQLCipher 加密库中，本地无法解密，
//! 因此监控颗粒度为「工具调用 / 文件修改 / 会话活跃」级别。

use super::{blank, publish, snapshot, store, AppHandle, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{BufRead, BufReader, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::Duration,
};

pub(super) const STATE: &str = "trae-status-state";
pub(super) const SNAPSHOT_KEY: &str = "trae-status-snapshot";
const EVENT_LIMIT: usize = 120;
const SESSION_EVENT_LIMIT: usize = 40;
const SESSION_LIMIT: usize = 1000;
const LOG_FILE_LIMIT: usize = 64;
const LOG_EVENT_LIMIT: usize = 200;
const MAX_LINE: usize = 512 * 1024;
const ID_PREVIEW: usize = 8;
const STAMP_LEN: usize = "2026-12-09T14:24:40.417+08:00".len();
/// Trae 没有会话结束信号，用最后事件时间推断：超过该时长无新事件视为空闲。
const ACTIVE_MS: u64 = 15 * 60 * 1000;

const PLAN_ITEM_MARKER: &str = "[PlanItemHandler] New plan item created ";
const PATCH_DISPATCH_MARKER: &str = "applyChatSnapshotPatch";
/// Trae 每轮对话流结束时写入的权威结束信号。
const STREAM_DONE_MARKER: &str = "[DoneHandler] Stream done event received ";
/// 每轮对话的元数据行，内含该轮用户消息明文（parsed_query）。
const METADATA_MARKER: &str = "[MetadataHandler] received metadata ";
/// 会话标题（首条用户消息）最大字符数，超长补省略号。
const TITLE_MAX_CHARS: usize = 24;

/// 日志流收集的会话元数据（SDK report 与 metadata 行）
#[derive(Default, Clone)]
struct SessionMeta {
    agent: String,
    model: String,
    /// 首条用户消息截断后的对话标题
    title: String,
}

/// 单个日志文件的增量读取状态
#[derive(Default)]
struct Log {
    offset: u64,
    events: Vec<Value>,
    /// 日志行给出的会话元数据（sessionId → agent/model/标题）
    meta: HashMap<String, SessionMeta>,
}

static LOGS: OnceLock<Mutex<HashMap<PathBuf, Log>>> = OnceLock::new();

/// 加密库消息转成的事件（sessionId → 事件列表，scan 时重建）
static CIPHER_EVENTS: OnceLock<Mutex<HashMap<String, Vec<Value>>>> = OnceLock::new();

fn cipher_events() -> &'static Mutex<HashMap<String, Vec<Value>>> {
    CIPHER_EVENTS.get_or_init(Default::default)
}

/// 从 state.vscdb 读出的会话元数据索引
#[derive(Default, Clone)]
struct SessionIndex {
    agents: HashMap<String, String>,
    models: HashMap<String, String>,
    /// 会话所属工作区的项目显示名（取自 workspace.json 的 folder/workspace URI）
    projects: HashMap<String, String>,
    /// 日志流给出的对话标题（首条用户消息），比项目名更贴近用户认知
    titles: HashMap<String, String>,
}

/// state.vscdb 的 mtime 缓存（毫秒时间戳），变化才重读
static DB_CACHE: OnceLock<Mutex<HashMap<PathBuf, u64>>> = OnceLock::new();
/// 每个数据库文件最近一次成功读取的索引
static CACHE_INDEX: OnceLock<Mutex<HashMap<PathBuf, SessionIndex>>> = OnceLock::new();

fn logs() -> &'static Mutex<HashMap<PathBuf, Log>> {
    LOGS.get_or_init(Default::default)
}

pub(super) fn enabled(app: &AppHandle) -> bool {
    store(app, STATE, json!({}))["enabled"] != false
}

pub(super) fn data_root() -> Option<PathBuf> {
    let base = std::env::var_os("APPDATA")?;
    // 国内版目录为 "Trae CN"，国际版为 "Trae"，优先取国内版。
    ["Trae CN", "Trae"]
        .iter()
        .map(|dir| Path::new(&base).join(dir))
        .find(|path| path.is_dir())
}

fn logs_root() -> Option<PathBuf> {
    let root = data_root()?.join("logs");
    root.is_dir().then_some(root)
}

/// 会话数据落盘文件：命中这些文件的事件代表会话状态已写库，需先失效消息缓存再扫描。
///
/// `database.db[-wal]`（`ModularData/ai-agent`）是会话正文的真实来源，`state.vscdb[-wal]`
/// 是会话索引；两者写入都视为「会话有更新」。
const SESSION_DB_FILES: [&str; 4] = [
    "state.vscdb",
    "state.vscdb-wal",
    "database.db",
    "database.db-wal",
];

/// 事件路径是否命中会话数据库（正文库 / 会话索引及其 WAL）。
fn hits_session_db(paths: &[PathBuf]) -> bool {
    paths.iter().any(|path| {
        path.file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| SESSION_DB_FILES.contains(&name))
    })
}

/// 事件驱动监控：logs、workspaceStorage 与正文库目录的文件事件触发扫描，替代固定周期轮询。
///
/// 监听目录缺失时由引擎退到父目录并按重试节奏重建；兜底节奏仅用于自愈。
pub(super) fn watch(app: AppHandle) -> super::watch::WatchHandle {
    let monitor = app.clone();
    super::watch::spawn(
        || {
            let Some(root) = data_root() else {
                return Vec::new();
            };
            vec![
                root.join("logs"),
                root.join("User").join("workspaceStorage"),
                // 会话正文真实来源：trae_cipher 读取的加密库所在目录
                root.join("ModularData").join("ai-agent"),
            ]
        },
        move |paths| {
            if hits_session_db(paths) {
                super::trae_cipher::invalidate_message_cache();
            }
            if !enabled(&monitor) {
                return;
            }
            if let Err(error) = scan(&monitor) {
                eprintln!("[Trae] {error}");
            }
        },
    )
}

/// 主扫描入口：tail 日志 + 读会话索引 + 组装并发布快照
pub(super) fn scan(app: &AppHandle) -> Result<Value> {
    tail_logs();
    let mut index = read_session_index();
    merge_live_meta(&mut index);
    merge_official_titles(&mut index);
    refresh_cipher_events();
    let state = store(app, STATE, json!({}));
    let current = build_snapshot(&state, &index);
    let old = snapshot(app, "trae");
    if ["events", "sessions", "heatmap"]
        .iter()
        .any(|field| old[field] != current[field])
    {
        publish(app, "trae", current)
    } else {
        Ok(old)
    }
}

/// 找最新的 Trae 运行会话目录（目录名为 YYYYMMDDTHHMMSS 时间戳，可直接排序）。
/// 新版 Trae 会把仅含主进程日志（aha_log）的目录也放进 logs 根，这类目录
/// 没有 AI 会话内容，必须排除，否则会遮住真正活跃的旧会话目录。
fn latest_session_dir(root: &Path) -> Option<PathBuf> {
    let mut dirs: Vec<(String, PathBuf)> = fs::read_dir(root)
        .ok()?
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            let name = path.file_name()?.to_string_lossy().into_owned();
            (path.is_dir()
                && name.len() == 15
                && name.as_bytes()[8] == b'T'
                && name.chars().all(|c| c.is_ascii_digit() || c == 'T')
                && has_window_dir(&path))
            .then_some((name.clone(), path))
        })
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    dirs.into_iter().next().map(|(_, path)| path)
}

/// 判断目录是否包含 windowN 子目录（即存在 AI 会话的渲染进程日志）。
fn has_window_dir(path: &Path) -> bool {
    fs::read_dir(path).into_iter().flatten().any(|entry| {
        entry.ok().is_some_and(|e| {
            let child = e.path();
            child.is_dir()
                && child.file_name().is_some_and(|v| {
                    let v = v.to_string_lossy();
                    v == "window1" || v.starts_with("window")
                })
        })
    })
}

/// 收集 renderer*.log 文件路径
fn renderer_logs(session_dir: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for window in fs::read_dir(session_dir).into_iter().flatten() {
        let Ok(window) = window else { continue };
        let window_dir = window.path();
        if !window_dir.is_dir() || !window_dir.file_name().is_some_and(|v| {
            let v = v.to_string_lossy();
            v == "window1" || v.starts_with("window")
        }) {
            continue;
        }
        for file in fs::read_dir(&window_dir).into_iter().flatten() {
            let Ok(file) = file else { continue };
            let path = file.path();
            if path.is_file()
                && path
                    .file_name()
                    .is_some_and(|v| v.to_string_lossy().starts_with("renderer"))
            {
                paths.push(path);
            }
        }
    }
    paths.sort();
    paths.truncate(LOG_FILE_LIMIT);
    paths
}

/// 增量读取所有 renderer 日志，解析出事件
fn tail_logs() {
    let Some(root) = logs_root() else { return };
    let Some(session_dir) = latest_session_dir(&root) else { return };
    let paths = renderer_logs(&session_dir);
    let mut logs = logs().lock().unwrap();
    // 只保留当前会话目录的日志缓存：Trae 每次启动会换新日志目录，
    // 历史条目无限累积使内存与每轮遍历量单调增长（M-10，与 dsh/codex 的 retain 对齐）。
    logs.retain(|path, _| paths.contains(path));
    for path in paths {
        let Ok(mut file) = File::open(&path) else { continue };
        let Ok(meta) = file.metadata() else { continue };
        let log = logs.entry(path.clone()).or_default();
        if meta.len() < log.offset {
            // 日志被重建：重置读取进度并清空该文件的旧事件，避免 id 重复。
            *log = Log::default();
            continue;
        }
        if meta.len() == log.offset {
            continue;
        }
        if file.seek(SeekFrom::Start(log.offset)).is_err() {
            continue;
        }
        let mut reader = BufReader::new(file);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            let bytes = line.len() as u64;
            log.offset += bytes;
            if bytes as usize > MAX_LINE {
                continue;
            }
            if let Some(event) = parse_line(&line, &path, log.offset) {
                log.events.insert(0, event);
                log.events.truncate(LOG_EVENT_LIMIT);
            }
            if let Some((session, agent, model)) = parse_sdk_report(&line) {
                let entry = log.meta.entry(session).or_default();
                entry.agent = agent;
                entry.model = model;
            }
            if let Some((session, title)) = parse_metadata_title(&line) {
                let entry = log.meta.entry(session).or_default();
                if entry.title.is_empty() {
                    entry.title = title;
                }
            }
        }
    }
}

/// 解析日志行首时间戳 `2026-12-09T14:24:40.417+08:00` 为 epoch 毫秒
fn parse_stamp(line: &str) -> Option<u64> {
    let stamp = line.get(..STAMP_LEN)?;
    let time = chrono::DateTime::parse_from_str(stamp, "%Y-%m-%dT%H:%M:%S%.3f%:z").ok()?;
    Some(time.timestamp_millis().max(0) as u64)
}

/// 从文本中提取首个配对的 JSON 对象（支持字符串内的引号转义）
fn extract_json(text: &str) -> Option<&str> {
    let start = text.find('{')?;
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (index, &byte) in bytes.iter().enumerate().skip(start) {
        if in_string {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
            continue;
        }
        match byte {
            b'"' => in_string = true,
            b'{' => depth += 1,
            b'}' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(&text[start..=index]);
                }
            }
            _ => {}
        }
    }
    None
}

fn event_id(path: &Path, offset: u64) -> String {
    let digest = Sha256::digest(path.to_string_lossy().as_bytes());
    format!("trae:{}:{offset}", hex::encode(&digest[..8]))
}

/// 解析单行日志为 CLI 事件；无匹配事件时返回 None
fn parse_line(line: &str, path: &Path, offset: u64) -> Option<Value> {
    let time = parse_stamp(line)?;
    let id = event_id(path, offset);
    if let Some(rest) = line.split_once(STREAM_DONE_MARKER).map(|(_, rest)| rest) {
        let value: Value = serde_json::from_str(extract_json(rest)?).ok()?;
        let session = value["sessionId"].as_str()?.to_owned();
        let status = value["status"].as_str().unwrap_or("completed");
        let mut event = super::payload_event(&json!({}), "Stop", &session, &Value::Null, time, &id);
        event["summary"] = json!(format!("Stop: {status}"));
        event["source"] = json!("log");
        event["detailProvider"] = Value::Null;
        return Some(event);
    }
    if let Some(rest) = line.split_once(PLAN_ITEM_MARKER).map(|(_, rest)| rest) {
        let value: Value = serde_json::from_str(extract_json(rest)?).ok()?;
        let session = value["sessionId"].as_str()?.to_owned();
        let tool = value["toolCallName"].as_str().unwrap_or("").trim();
        let tool = if tool.is_empty() { "Plan" } else { tool };
        let mut payload = json!({"toolName": tool, "tool_input": Value::Null});
        if let Some(item) = value["planItemId"].as_str() {
            payload["toolUseId"] = json!(item);
        }
        let mut event = super::payload_event(&payload, "PreToolUse", &session, &Value::Null, time, &id);
        event["summary"] = json!(format!("PreToolUse: {tool}"));
        event["source"] = json!("log");
        // 无外部详情服务；payload_event 默认写入 claude，必须清空以走内联 detailItems。
        event["detailProvider"] = Value::Null;
        return Some(event);
    }
    if line.contains(PATCH_DISPATCH_MARKER) && line.contains("command dispatch") {
        let value: Value = serde_json::from_str(extract_json(line)?).ok()?;
        let session = value["chatSessionId"].as_str()?.to_owned();
        let path_text = value["path"].as_str().unwrap_or("");
        let file = Path::new(path_text)
            .file_name()
            .map(|v| v.to_string_lossy().into_owned())
            .unwrap_or_else(|| path_text.to_owned());
        let payload = json!({"toolName": "Edit", "tool_input": file});
        let mut event = super::payload_event(&payload, "PostToolUse", &session, &Value::Null, time, &id);
        event["summary"] = json!(format!("PostToolUse: {file}"));
        event["source"] = json!("log");
        event["detailProvider"] = Value::Null;
        return Some(event);
    }
    None
}

/// 解析 SDK report 行中的 key=value 元数据（agent_type / chat_model / chat_session_id）
fn parse_sdk_report(line: &str) -> Option<(String, String, String)> {
    let start = line.find("SDK report")?;
    let body = &line[start..];
    let mut agent = String::new();
    let mut model = String::new();
    let mut session = String::new();
    for part in body.split(", ") {
        if let Some(value) = part.strip_prefix("agent_type=") {
            agent = value.trim().to_owned();
        } else if let Some(value) = part.strip_prefix("chat_model=") {
            model = value.trim().to_owned();
        } else if let Some(value) = part.strip_prefix("chat_session_id=") {
            session = value.trim().to_owned();
        }
    }
    (!session.is_empty()).then_some((session, agent, model))
}

/// 解析 MetadataHandler 行中的该轮用户消息明文，作为会话标题来源。
/// 每轮都会写该行；调用方以首次写入为准，即首条用户消息。
fn parse_metadata_title(line: &str) -> Option<(String, String)> {
    let rest = line.split_once(METADATA_MARKER).map(|(_, rest)| rest)?;
    let value: Value = serde_json::from_str(extract_json(rest)?).ok()?;
    let session = value["session_id"]
        .as_str()
        .or_else(|| value["sessionId"].as_str())?
        .to_owned();
    let query = value["user_message_context"]["parsed_query"].as_array()?;
    let text = query
        .iter()
        .filter_map(|item| item.as_str())
        .map(str::trim)
        .find(|part| !part.is_empty())?;
    let title = truncate_title(text);
    (!title.is_empty()).then_some((session, title))
}

/// 标题按字符截断，超长补省略号。
fn truncate_title(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= TITLE_MAX_CHARS {
        return trimmed.to_owned();
    }
    let head: String = trimmed.chars().take(TITLE_MAX_CHARS).collect();
    format!("{head}…")
}

/// 打开会话索引数据库。
/// Trae 正在运行时其 state.vscdb 处于 WAL 模式；只读 URI 连接会因 -shm 初始化
/// 无限等待写锁，因此用默认连接并置 query_only 保证只读语义（调研实证可行）。
fn open_session_db(path: &Path) -> Result<rusqlite::Connection> {
    let connection = rusqlite::Connection::open(path).map_err(|e| e.to_string())?;
    connection
        .busy_timeout(Duration::from_millis(500))
        .map_err(|e| e.to_string())?;
    connection
        .pragma_update(None, "query_only", true)
        .map_err(|e| e.to_string())?;
    Ok(connection)
}

/// 读取 ItemTable 中的字符串键值
fn read_string_value(connection: &rusqlite::Connection, key: &str) -> Option<String> {
    connection
        .query_row(
            "SELECT value FROM ItemTable WHERE key = ?",
            [key],
            |row| row.get::<usize, String>(0),
        )
        .ok()
}

/// 扫描 workspaceStorage 下所有工作区的 state.vscdb，聚合会话元数据。
/// 文件 mtime 未变化时沿用缓存，避免每轮全量读 SQLite。
fn read_session_index() -> SessionIndex {
    let mut index = SessionIndex::default();
    let Some(workspaces) = data_root().map(|root| root.join("User").join("workspaceStorage")) else {
        return index;
    };
    let Ok(entries) = fs::read_dir(&workspaces) else {
        return index;
    };
    let mut cache = DB_CACHE.get_or_init(Default::default).lock().unwrap();
    for entry in entries.flatten() {
        let db = entry.path().join("state.vscdb");
        if !db.is_file() {
            continue;
        }
        let mtime = fs::metadata(&db)
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(u64::MAX);
        if cache.get(&db).is_some_and(|seen| *seen == mtime) {
            let cached = CACHE_INDEX
                .get_or_init(Default::default)
                .lock()
                .unwrap()
                .get(&db)
                .cloned();
            if let Some(cached) = cached {
                for (id, agent) in cached.agents {
                    index.agents.entry(id).or_insert(agent);
                }
                for (id, model) in cached.models {
                    index.models.entry(id).or_insert(model);
                }
                for (id, project) in cached.projects {
                    index.projects.entry(id).or_insert(project);
                }
            }
            continue;
        }
        let Ok(connection) = open_session_db(&db) else {
            continue;
        };
        let mut fresh = SessionIndex::default();
        if let Some(text) = read_string_value(&connection, "icube_session_agent_map") {
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&text) {
                for (id, agent) in map {
                    if let Some(agent) = agent.as_str() {
                        fresh.agents.entry(id).or_insert_with(|| agent.to_owned());
                    }
                }
            }
        }
        // 该工作区下的会话统一映射到项目名，标题展示为 "Agent · 项目名"
        if let Some(project) = fs::read_to_string(entry.path().join("workspace.json"))
            .ok()
            .and_then(|text| workspace_project_name(&text))
        {
            for id in fresh.agents.keys() {
                fresh.projects.entry(id.clone()).or_insert_with(|| project.clone());
            }
        }
        for (id, agent) in &fresh.agents {
            index.agents.entry(id.clone()).or_insert_with(|| agent.clone());
        }
        for (id, model) in &fresh.models {
            index.models.entry(id.clone()).or_insert_with(|| model.clone());
        }
        for (id, project) in &fresh.projects {
            index.projects.entry(id.clone()).or_insert_with(|| project.clone());
        }
        cache.insert(db.clone(), mtime);
        drop(connection);
        CACHE_INDEX.get_or_init(Default::default).lock().unwrap().insert(db, fresh);
    }
    index
}

/// 把日志流中收集到的会话元数据合并进索引（比 vscdb 更实时）
fn merge_live_meta(index: &mut SessionIndex) {
    let logs = logs().lock().unwrap();
    for log in logs.values() {
        for (session, meta) in &log.meta {
            if !meta.agent.is_empty() {
                index.agents.insert(session.clone(), meta.agent.clone());
            }
            if !meta.model.is_empty() {
                index.models.insert(session.clone(), meta.model.clone());
            }
            if !meta.title.is_empty() {
                index.titles.insert(session.clone(), meta.title.clone());
            }
        }
    }
}

/// 用加密数据库中的官方会话标题覆盖日志推导的标题（官方标题最权威）。
/// 数据库 60 秒节流读取，Trae 未安装或解密失败时静默保留现有标题。
fn merge_official_titles(index: &mut SessionIndex) {
    for (session, title) in super::trae_cipher::read_session_titles() {
        index.titles.insert(session, title);
    }
}

/// 日志流中最新事件所属会话（当前活跃会话）
fn latest_active_session() -> Option<String> {
    let logs = logs().lock().unwrap();
    logs.values()
        .flat_map(|log| log.events.iter())
        .max_by_key(|event| event["createdAt"].as_u64().unwrap_or(0))
        .and_then(|event| event["sessionId"].as_str().map(str::to_owned))
}

/// 把加密库中最近的对话消息（用户提问与 Agent 回复正文）转为事件并入事件流缓存。
/// 读取内部有 15 秒节流；Trae 未安装或解密失败时静默保留上次结果。
/// 若加密库最新会话与日志流活跃会话不一致（幽灵会话/脏数据），丢弃本次结果。
fn refresh_cipher_events() {
    let Some(live_session) = latest_active_session() else { return };
    let Some((db_session, messages)) = super::trae_cipher::read_latest_messages(20) else { return };
    if db_session != live_session {
        return;
    }
    let events: Vec<Value> = messages
        .into_iter()
        .map(|message| {
            let event_name = if message.role == "user" { "UserMessage" } else { "AssistantMessage" };
            json!({
                "id": format!("cipher-{}", message.message_id),
                "sessionId": live_session,
                "eventName": event_name,
                "kind": "chat",
                "summary": message.text,
                "createdAt": message.created_at * 1000,
                "detailProvider": Value::Null,
                "payload": {
                    "toolName": Value::Null,
                    "tool_input": Value::Null,
                    "awaiting": message.awaiting,
                    "toolCalls": message.tool_calls,
                },
            })
        })
        .collect();
    let mut map = cipher_events().lock().unwrap();
    if !map.is_empty() && map.keys().next().map(String::as_str).unwrap_or("") != live_session {
        map.clear();
    }
    map.insert(live_session.clone(), events);
}

/// agent 内部标识转友好名称
fn agent_label(agent: &str) -> &str {
    match agent {
        "" => "",
        "solo_agent" => "SOLO Agent",
        "solo_coder" => "SOLO Coder",
        other if other.starts_with("custom_") => "Custom Agent",
        other => other,
    }
}

fn shorten(id: &str) -> &str {
    id.get(..ID_PREVIEW).unwrap_or(id)
}

/// 解码 URI 路径段中的 %XX 转义（如 %3A → :、%20 → 空格、多字节中文）。
fn decode_percent(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = bytes.get(index + 1..index + 3)?;
            let value = u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?;
            out.push(value);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// 从 workspace.json 文本提取项目显示名：folder/workspace URI 的最后一段，
/// 多根工作区去掉 .code-workspace 后缀。
fn workspace_project_name(text: &str) -> Option<String> {
    let value: Value = serde_json::from_str(text).ok()?;
    let uri = value["folder"]
        .as_str()
        .or_else(|| value["workspace"].as_str())?;
    let segment = uri
        .trim_end_matches('/')
        .rsplit('/')
        .find(|part| !part.is_empty())?;
    let decoded = decode_percent(segment)?;
    let name = decoded.strip_suffix(".code-workspace").unwrap_or(&decoded);
    (!name.is_empty()).then(|| name.to_owned())
}

/// 会话标题：Agent 类型 + 所属项目名；项目名不可得时回退会话 ID 短哈希。
fn session_title(agent: &str, project: &str, id: &str) -> String {
    let label = agent_label(agent);
    let label = if label.is_empty() { "Trae" } else { label };
    if project.is_empty() {
        format!("{label} · {}", shorten(id))
    } else {
        format!("{label} · {project}")
    }
}

/// 按清理状态过滤事件
fn visible(event: &Value, clear_before: u64, deleted: &HashMap<String, u64>) -> bool {
    let created = event["createdAt"].as_u64().unwrap_or(0);
    if created < clear_before {
        return false;
    }
    if let Some(session) = event["sessionId"].as_str() {
        if deleted.get(session).is_some_and(|before| created < *before) {
            return false;
        }
    }
    true
}

/// 按最后事件推断会话阶段：流结束信号优先，时间阈值仅作为日志缺失时的兜底。
fn resolve_phase(last_event_name: &str, last_event_at: u64) -> &'static str {
    if last_event_name == "Stop" {
        return "idle";
    }
    session_phase(last_event_at)
}

/// 按最后事件时间推断会话阶段：Trae 的对话结束信号在加密库中无法读取。
fn session_phase(last_event_at: u64) -> &'static str {
    if last_event_at == 0 {
        return "idle";
    }
    if super::now().saturating_sub(last_event_at) <= ACTIVE_MS {
        "running"
    } else {
        "idle"
    }
}

/// 组装 Trae 监控快照（sessions / events / heatmap 全量重建）
fn build_snapshot(state: &Value, index: &SessionIndex) -> Value {
    let clear_before = state["clearBefore"].as_u64().unwrap_or(0);
    let deleted: HashMap<String, u64> = state["deletedBeforeBySession"]
        .as_object()
        .map(|map| {
            map.iter()
                .filter_map(|(key, value)| {
                    value.as_u64().map(|value| (key.clone(), value))
                })
                .collect()
        })
        .unwrap_or_default();

    let mut by_session: HashMap<String, Vec<Value>> = HashMap::new();
    {
        let logs = logs().lock().unwrap();
        for log in logs.values() {
            for event in &log.events {
                if visible(event, clear_before, &deleted) {
                    let session = event["sessionId"].as_str().unwrap_or("").to_owned();
                    by_session.entry(session).or_default().push(event.clone());
                }
            }
        }
    }
    // 加密库消息（用户提问与 Agent 回复正文）并入事件流
    {
        let cipher = cipher_events().lock().unwrap();
        for (session, events) in cipher.iter() {
            for event in events {
                if visible(event, clear_before, &deleted) {
                    by_session.entry(session.clone()).or_default().push(event.clone());
                }
            }
        }
    }

    // SDK report 行也会补充会话（accept 行为包含会话元数据），需要在 tail 时收集；
    // 这里仅汇总已解析出的事件，会话集合 = 有事件的会话 ∪ state.vscdb 索引的会话。
    let mut ids: HashSet<String> = by_session.keys().cloned().collect();
    ids.extend(index.agents.keys().cloned());

    let mut sessions = Vec::new();
    for id in ids {
        let mut events = by_session.remove(&id).unwrap_or_default();
        events.sort_by_key(|event| std::cmp::Reverse(event["createdAt"].as_u64().unwrap_or(0)));
        events.truncate(SESSION_EVENT_LIMIT);
        let agent = index
            .agents
            .get(&id)
            .cloned()
            .unwrap_or_else(|| String::from("trae"));
        let model = index.models.get(&id).cloned().unwrap_or_default();
        // 标题主体优先级：对话首条用户消息 > 工作区项目名 > 会话 ID 短哈希
        let subject = index
            .titles
            .get(&id)
            .or_else(|| index.projects.get(&id))
            .map(String::as_str)
            .unwrap_or("");
        let last = events.first().cloned().unwrap_or(Value::Null);
        let last_event_at = last["createdAt"].as_u64().unwrap_or(0);
        // phase 只由"动作事件"决定：消息事件（用户提问/Agent 回复正文）的落库时间可能晚于
        // Stop 日志，若参与判定会让会话在回答结束后仍显示运行中、卡片无法自动收起。
        let last_action = events
            .iter()
            .find(|event| !matches!(event["eventName"].as_str(), Some("UserMessage") | Some("AssistantMessage")))
            .cloned()
            .unwrap_or(Value::Null);
        let mut phase = resolve_phase(
            last_action["eventName"].as_str().unwrap_or(""),
            last_action["createdAt"].as_u64().unwrap_or(0),
        )
        .to_owned();
        // 交互等待态：流已结束（idle）但最新 Agent 回合末尾停在工具调用上——
        // 提问等回答或等权限批准。覆盖为 waiting_permission 并挂 pendingPermission，
        // 复用前端等待授权卡渲染；用户回答/批准后新消息写入，awaiting 自动清除。
        let awaiting = last["payload"]["awaiting"].as_str().unwrap_or("");
        let mut pending_permission = Value::Null;
        if phase == "idle" && !awaiting.is_empty() {
            phase = "waiting_permission".into();
            let tool = last["payload"]["toolCalls"]
                .as_array()
                .and_then(|list| list.last())
                .and_then(Value::as_str)
                .unwrap_or("Agent");
            let hint = if awaiting == "user" {
                "Agent 提出了问题，等待你回答"
            } else {
                "Agent 请求执行操作，等待你确认"
            };
            pending_permission = json!({
                "id": format!("trae-await:{}", last["id"].as_str().unwrap_or("unknown")),
                "eventName": "PermissionRequest",
                "kind": "tool",
                "summary": hint,
                "createdAt": last_event_at,
                "toolName": tool,
                "toolInputPreview": Value::Null,
                "raw": {"tool_input": {"description": hint, "command": ""}},
            });
        }
        sessions.push(json!({
            "id": id,
            "title": session_title(&agent, subject, &id),
            "agentType": agent,
            "model": model,
            "cwd": Value::Null,
            "transcriptPath": Value::Null,
            "phase": phase,
            "lastSummary": last.get("summary").cloned().unwrap_or(Value::Null),
            "lastEventAt": last_event_at,
            "pendingPermission": pending_permission,
            "events": events,
        }));
    }
    sessions.sort_by_key(|session| std::cmp::Reverse(session["lastEventAt"].as_u64().unwrap_or(0)));
    sessions.truncate(SESSION_LIMIT);

    let mut events: Vec<Value> = sessions
        .iter()
        .flat_map(|session| session["events"].as_array().cloned().unwrap_or_default())
        .collect();
    events.sort_by_key(|event| std::cmp::Reverse(event["createdAt"].as_u64().unwrap_or(0)));
    events.truncate(EVENT_LIMIT);

    // heatmap 全量聚合：tool 按工具事件计数，session 按「当天有活动的会话数」计数。
    let mut heatmap: HashMap<String, [u64; 3]> = HashMap::new();
    for session in &sessions {
        let mut days: HashSet<String> = HashSet::new();
        for event in session["events"].as_array().unwrap_or(&Vec::new()) {
            let Some(date) = chrono::DateTime::from_timestamp_millis(
                event["createdAt"].as_u64().unwrap_or(0) as i64,
            ) else {
                continue;
            };
            let key = date.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string();
            let bucket = heatmap.entry(key.clone()).or_insert([0, 0, 0]);
            if event["eventName"].as_str().is_some_and(|name| {
                name == "PreToolUse" || name == "PostToolUse"
            }) {
                bucket[1] += 1;
            }
            days.insert(key);
        }
        for day in days {
            heatmap.entry(day).or_insert([0, 0, 0])[0] += 1;
        }
    }
    let heatmap: Value = Value::Object(
        heatmap
            .into_iter()
            .map(|(day, counts)| {
                (
                    day,
                    json!({"session": counts[0], "tool": counts[1], "prompt": counts[2]}),
                )
            })
            .collect::<serde_json::Map<String, Value>>(),
    );

    let mut current = blank();
    current["enabled"] = json!(true);
    current["receiverRunning"] = json!(true);
    current["settingsPath"] = json!(data_root().map(|root| root.join("logs").to_string_lossy().into_owned()).unwrap_or_default());
    current["sessions"] = json!(sessions);
    current["events"] = json!(events);
    current["heatmap"] = heatmap;
    current
}

#[cfg(test)]
mod tests {
    use super::*;

    /// build_snapshot 读取全局 logs()/cipher_events()；注入类测试共享此锁串行执行。
    static BUILD_SNAPSHOT_LOCK: Mutex<()> = Mutex::new(());

    const PLAN_LINE: &str = "2026-12-09T14:24:40.417+08:00 [info] [trae-chat-core] [PlanItemHandler] New plan item created {\"sessionId\":\"6b181d8fe98375a7c0a550f0\",\"planItemId\":\"pi_1\",\"toolCallName\":\"Edit\"}";
    const PATCH_LINE: &str = "2026-12-09T14:24:42.471+08:00 [info] [tooling] [applyChatSnapshotPatch][1f72] command dispatch [{\"path\":\"d:\\\\elsland\\\\main.ts\",\"chatSessionId\":\"6b181d8fe98375a7c0a550f0\",\"fileAction\":\"modified\"}]";
    const SDK_LINE: &str = "2026-12-09T14:24:42.357+08:00 [info] [ai-chat][ContributionService] SDK report start: source=ai_chat, behaviorType=accept, agent_type=solo_agent, chat_model=glm-5.3-flash, chat_session_id=6b181d8fe98375a7c0a550f0, is_auto_accept=1";
    const DONE_LINE: &str = "2026-12-09T17:14:41.333+08:00 [info] [trae-chat-core] [DoneHandler] Stream done event received {\"sessionId\":\"6b181d8fe98375a7c0a550f0\",\"status\":\"completed\",\"agentMessageId\":\"6b191838abd37b7f316de8e8\"}";

    #[test]
    fn detects_state_vscdb_events() {
        let db = PathBuf::from(r"C:\Users\a\AppData\Roaming\Trae CN\User\workspaceStorage\w1\state.vscdb");
        let wal = PathBuf::from(r"C:\Users\a\AppData\Roaming\Trae CN\User\workspaceStorage\w1\state.vscdb-wal");
        assert!(hits_session_db(&[db]));
        assert!(hits_session_db(&[wal]));
        assert!(hits_session_db(&[PathBuf::from("renderer.log"), PathBuf::from("w1/state.vscdb")]));
        assert!(!hits_session_db(&[PathBuf::from("renderer.log")]));
        assert!(!hits_session_db(&[PathBuf::from("state.vscdb-journal")]));
        assert!(!hits_session_db(&[]));
    }

    #[test]
    fn detects_message_database_events() {
        // 会话正文来自 ModularData/ai-agent/database.db，命中它才需要失效消息缓存
        let db = PathBuf::from(r"C:\Users\a\AppData\Roaming\Trae CN\ModularData\ai-agent\database.db");
        let wal = PathBuf::from(r"C:\Users\a\AppData\Roaming\Trae CN\ModularData\ai-agent\database.db-wal");
        assert!(hits_session_db(&[db]));
        assert!(hits_session_db(&[wal]));
        assert!(hits_session_db(&[PathBuf::from("renderer.log"), PathBuf::from("ai-agent/database.db")]));
        assert!(!hits_session_db(&[PathBuf::from("database.db-journal")]));
        assert!(!hits_session_db(&[PathBuf::from("other.db")]));
    }

    #[test]
    fn parses_log_timestamp() {
        assert_eq!(
            parse_stamp(PLAN_LINE),
            chrono::DateTime::parse_from_rfc3339("2026-12-09T14:24:40.417+08:00")
                .ok()
                .map(|v| v.timestamp_millis() as u64)
        );
        assert_eq!(parse_stamp("no stamp"), None);
    }

    #[test]
    fn extracts_balanced_json() {
        let text = r#"prefix {"a":"x}y\"z","b":{"c":1}} suffix"#;
        assert_eq!(
            extract_json(text),
            Some(r#"{"a":"x}y\"z","b":{"c":1}}"#)
        );
        assert_eq!(extract_json("no json"), None);
    }

    #[test]
    fn parses_plan_item_line() {
        let event = parse_line(PLAN_LINE, Path::new("renderer.log"), 100).unwrap();
        assert_eq!(event["eventName"], "PreToolUse");
        assert_eq!(event["toolName"], "Edit");
        assert_eq!(event["sessionId"], "6b181d8fe98375a7c0a550f0");
        assert_eq!(event["source"], "log");
    }

    #[test]
    fn parses_snapshot_patch_line() {
        let event = parse_line(PATCH_LINE, Path::new("renderer.log"), 200).unwrap();
        assert_eq!(event["eventName"], "PostToolUse");
        assert_eq!(event["toolName"], "Edit");
        assert_eq!(event["sessionId"], "6b181d8fe98375a7c0a550f0");
        assert!(event["summary"].as_str().unwrap().contains("main.ts"));
    }

    #[test]
    fn ignores_unrelated_lines() {
        assert!(parse_line("2026-12-09T14:24:40.417+08:00 [info] noise", Path::new("r.log"), 1).is_none());
        assert!(parse_line("noise without stamp", Path::new("r.log"), 2).is_none());
    }

    #[test]
    fn parses_sdk_report_metadata() {
        let (session, agent, model) = parse_sdk_report(SDK_LINE).unwrap();
        assert_eq!(session, "6b181d8fe98375a7c0a550f0");
        assert_eq!(agent, "solo_agent");
        assert_eq!(model, "glm-5.3-flash");
    }

    #[test]
    fn session_title_falls_back_to_id() {
        assert_eq!(session_title("", "", "6b181d8fe98375a7c0a550f0"), "Trae · 6b181d8f");
        assert_eq!(session_title("solo_agent", "", "6b181d8fe98375a7c0a550f0"), "SOLO Agent · 6b181d8f");
        assert_eq!(session_title("custom_123", "eIsland", "6b181d8fe98375a7c0a550f0"), "Custom Agent · eIsland");
    }

    #[test]
    fn parses_metadata_line_as_session_title() {
        let line = concat!(
            "2026-12-09T21:30:25.025+08:00 [info] [trae-chat-core] [MetadataHandler] received metadata ",
            r#"{"sessionId":"6b181d8fe98375a7c0a550f0","message_type":"task","message_index":56,"agent_type":"solo_agent","#,
            r#""user_message_context":{"parsed_query":["将会话标题SOLO Agent · 6d181dbf改为标题","\n","将左边的图标改为Trae的图标","\n"]}}"#
        );
        let (session, title) = parse_metadata_title(line).unwrap();
        assert_eq!(session, "6b181d8fe98375a7c0a550f0");
        // 首段有效文本超过 TITLE_MAX_CHARS 时截断补省略号
        assert_eq!(title, "将会话标题SOLO Agent · 6d181d…");
        assert!(parse_metadata_title("noise without marker").is_none());
    }

    #[test]
    fn metadata_title_takes_first_short_message() {
        let line = concat!(
            "2026-12-09T21:30:25.025+08:00 [info] [trae-chat-core] [MetadataHandler] received metadata ",
            r#"{"session_id":"6b181d8fe98375a7c0a550f0","user_message_context":{"parsed_query":["","\n","修一下构建","\n"]}}"#
        );
        let (_, title) = parse_metadata_title(line).unwrap();
        assert_eq!(title, "修一下构建");
    }

    #[test]
    fn truncate_title_limits_chars_with_ellipsis() {
        let long = "将".repeat(TITLE_MAX_CHARS + 4);
        let truncated = truncate_title(&long);
        assert_eq!(truncated.chars().count(), TITLE_MAX_CHARS + 1);
        assert!(truncated.ends_with('…'));
        assert_eq!(truncate_title("  短标题  "), "短标题");
    }

    #[test]
    fn message_events_do_not_keep_phase_running() {
        let _guard = BUILD_SNAPSHOT_LOCK.lock().unwrap();
        let session = "sess123";
        {
            // 消息事件落库时间晚于 Stop 日志（异步落库），不应影响 phase
            let mut map = cipher_events().lock().unwrap();
            map.insert(
                session.to_owned(),
                vec![json!({
                    "id": "cipher-m1", "sessionId": session, "eventName": "AssistantMessage",
                    "kind": "chat", "summary": "回答正文", "createdAt": 2_000u64, "detailProvider": Value::Null,
                })],
            );
        }
        {
            let stop = json!({
                "id": "e1", "sessionId": session, "eventName": "Stop",
                "summary": "Stop: completed", "createdAt": 1_500u64, "detailProvider": Value::Null,
            });
            let mut logs = logs().lock().unwrap();
            logs.insert(
                PathBuf::from("test-message-phase.log"),
                Log { offset: 0, events: vec![stop], meta: HashMap::new() },
            );
        }
        let snapshot = build_snapshot(&json!({}), &SessionIndex::default());
        let session_value = &snapshot["sessions"][0];
        assert_eq!(session_value["id"], session);
        // phase 收起：最新动作事件是 Stop
        assert_eq!(session_value["phase"], "idle");
        // 卡片摘要仍展示 Agent 回复正文
        assert_eq!(session_value["lastSummary"], "回答正文");
        // 清理全局状态，避免影响其他测试
        cipher_events().lock().unwrap().clear();
        logs().lock().unwrap().clear();
    }

    /// 注入 cipher 消息事件 + Stop 日志事件并构建快照的测试辅助。
    fn build_snapshot_with_awaiting(awaiting: &str) -> Value {
        let _guard = BUILD_SNAPSHOT_LOCK.lock().unwrap();
        let session = "sess-await";
        let mut payload = json!({"toolName": Value::Null, "tool_input": Value::Null});
        if !awaiting.is_empty() {
            payload["awaiting"] = json!(awaiting);
            payload["toolCalls"] = json!(if awaiting == "user" { ["AskUserQuestion"] } else { ["Shell"] });
        }
        {
            let mut map = cipher_events().lock().unwrap();
            map.insert(
                session.to_owned(),
                vec![json!({
                    "id": "cipher-await1", "sessionId": session, "eventName": "AssistantMessage",
                    "kind": "chat", "summary": "回合末尾", "createdAt": 2_000u64,
                    "detailProvider": Value::Null, "payload": payload,
                })],
            );
        }
        {
            let stop = json!({
                "id": "e-stop", "sessionId": session, "eventName": "Stop",
                "summary": "Stop: completed", "createdAt": 1_500u64, "detailProvider": Value::Null,
            });
            let mut logs = logs().lock().unwrap();
            logs.insert(
                PathBuf::from("test-awaiting.log"),
                Log { offset: 0, events: vec![stop], meta: HashMap::new() },
            );
        }
        let snapshot = build_snapshot(&json!({}), &SessionIndex::default());
        cipher_events().lock().unwrap().clear();
        logs().lock().unwrap().clear();
        snapshot["sessions"][0].clone()
    }

    #[test]
    fn awaiting_user_overrides_phase_and_pends_question() {
        let session_value = build_snapshot_with_awaiting("user");
        // 提问等待回答：phase 覆盖为 waiting_permission，pendingPermission 提示文案可回答。
        assert_eq!(session_value["phase"], "waiting_permission");
        assert_eq!(
            session_value["pendingPermission"]["raw"]["tool_input"]["description"],
            "Agent 提出了问题，等待你回答"
        );
        assert_eq!(session_value["pendingPermission"]["toolName"], "AskUserQuestion");
    }

    #[test]
    fn awaiting_permission_pends_confirmation_hint() {
        let session_value = build_snapshot_with_awaiting("permission");
        assert_eq!(session_value["phase"], "waiting_permission");
        assert_eq!(
            session_value["pendingPermission"]["raw"]["tool_input"]["description"],
            "Agent 请求执行操作，等待你确认"
        );
        assert_eq!(session_value["pendingPermission"]["toolName"], "Shell");
    }

    #[test]
    fn running_phase_ignores_stale_awaiting_flag() {
        let _guard = BUILD_SNAPSHOT_LOCK.lock().unwrap();
        // 流式进行中（last_action 是新鲜的 PreToolUse）不覆盖等待态，避免中途误报。
        let session = "sess-running";
        {
            let mut map = cipher_events().lock().unwrap();
            map.insert(
                session.to_owned(),
                vec![json!({
                    "id": "cipher-run1", "sessionId": session, "eventName": "AssistantMessage",
                    "kind": "chat", "summary": "流式中", "createdAt": 2_000u64, "detailProvider": Value::Null,
                    "payload": {"awaiting": "permission", "toolCalls": ["Shell"]},
                })],
            );
        }
        {
            // PreToolUse 时间取"当前时间"，确保处于 ACTIVE 窗口内（phase=running）。
            let action = json!({
                "id": "e-tool", "sessionId": session, "eventName": "PreToolUse",
                "summary": "PreToolUse: Shell", "createdAt": super::super::now(), "detailProvider": Value::Null,
            });
            let mut logs = logs().lock().unwrap();
            logs.insert(
                PathBuf::from("test-running-awaiting.log"),
                Log { offset: 0, events: vec![action], meta: HashMap::new() },
            );
        }
        let snapshot = build_snapshot(&json!({}), &SessionIndex::default());
        cipher_events().lock().unwrap().clear();
        logs().lock().unwrap().clear();
        let session_value = &snapshot["sessions"][0];
        assert_eq!(session_value["phase"], "running");
        assert_eq!(session_value["pendingPermission"], Value::Null);
    }

    #[test]
    fn workspace_project_name_parses_uri_segment() {
        assert_eq!(
            workspace_project_name(r#"{"folder":"file:///c%3A/Users/saipeng/Desktop/English"}"#).as_deref(),
            Some("English")
        );
        assert_eq!(
            workspace_project_name(r#"{"workspace":"file:///c%3A/x/solo-lite-runtime.code-workspace"}"#).as_deref(),
            Some("solo-lite-runtime")
        );
        assert_eq!(
            workspace_project_name(r#"{"folder":"file:///d%3A/elsland/eIsland"}"#).as_deref(),
            Some("eIsland")
        );
        assert_eq!(
            workspace_project_name(r#"{"folder":"file:///d%3A/%E9%A1%B9%E7%9B%AE"}"#).as_deref(),
            Some("项目")
        );
        assert_eq!(workspace_project_name("not json"), None);
        assert_eq!(workspace_project_name(r#"{"folder":""}"#), None);
    }

    #[test]
    fn parses_stream_done_line_as_stop_event() {
        let event = parse_line(DONE_LINE, Path::new("renderer.log"), 300).unwrap();
        assert_eq!(event["eventName"], "Stop");
        assert_eq!(event["kind"], "completed");
        assert_eq!(event["sessionId"], "6b181d8fe98375a7c0a550f0");
        assert_eq!(event["summary"], "Stop: completed");
        assert!(event["detailProvider"].is_null());
    }

    #[test]
    fn resolve_phase_prefers_stream_done_signal() {
        let now = super::super::now();
        assert_eq!(resolve_phase("Stop", now), "idle");
        assert_eq!(resolve_phase("PreToolUse", now), "running");
        assert_eq!(resolve_phase("PreToolUse", now - ACTIVE_MS - 1000), "idle");
        assert_eq!(resolve_phase("", 0), "idle");
    }

    #[test]
    fn session_phase_uses_last_event_recency() {
        let now = super::super::now();
        assert_eq!(session_phase(0), "idle");
        assert_eq!(session_phase(now), "running");
        assert_eq!(session_phase(now - ACTIVE_MS), "running");
        assert_eq!(session_phase(now - ACTIVE_MS - 1000), "idle");
    }

    #[test]
    #[ignore = "需要本机安装 Trae；用 `cargo test trae -- --ignored` 做真实数据冒烟验证"]
    fn real_trae_logs_smoke() {
        tail_logs();
        let (files, total, meta_count) = {
            let logs = logs().lock().unwrap();
            (
                logs.len(),
                logs.values().map(|log| log.events.len()).sum::<usize>(),
                logs.values().map(|log| log.meta.len()).sum::<usize>(),
            )
        };
        println!("[smoke] trae log files tracked: {files}, parsed events: {total}");
        println!("[smoke] session metadata entries: {meta_count}");
        let index = {
            let mut index = read_session_index();
            merge_live_meta(&mut index);
            index
        };
        println!("[smoke] indexed sessions: {}", index.agents.len());
        let snapshot = build_snapshot(&json!({}), &index);
        println!("[smoke] sessions: {}, events: {}, heatmap days: {}",
            snapshot["sessions"].as_array().map_or(0, Vec::len),
            snapshot["events"].as_array().map_or(0, Vec::len),
            snapshot["heatmap"].as_object().map_or(0, |m| m.len()),
        );
        for session in snapshot["sessions"].as_array().unwrap_or(&Vec::new()).iter().take(5) {
            let names: Vec<&str> = session["events"]
                .as_array()
                .map(|events| events.iter().take(3).filter_map(|e| e["eventName"].as_str()).collect())
                .unwrap_or_default();
            println!("[smoke] session {} phase={} title={} last={} events={:?}",
                shorten(session["id"].as_str().unwrap_or("")),
                session["phase"].as_str().unwrap_or(""),
                session["title"].as_str().unwrap_or(""),
                session["lastEventAt"],
                names,
            );
        }
        for event in snapshot["events"].as_array().unwrap_or(&Vec::new()).iter().take(5) {
            println!("[smoke] {}", event);
        }
        assert!(snapshot["sessions"].as_array().is_some_and(|v| !v.is_empty()), "expected real Trae sessions");
    }
}
