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

//! Qoder（Qoder CN）会话监控：扫描 `~/.qoder-cn/logs/sessions` 下的会话分段日志
//! （`<workspace>/<sessionId>/segments/<runId>.jsonl`），解析会话配置与生命周期 /
//! 工具钩子事件，与 Claude Code / Codex / Trae / DSH 一致组装统一 CLI 快照。
//! Qoder 的对话正文仅存云端，本地没有明文，因此监控颗粒度为
//! 「会话 / 回合 / 工具调用」级别。

use super::{blank, now, payload_event, publish, snapshot, store, AppHandle, Result};
use notify::{
    event::{AccessKind, EventKind},
    Event, RecommendedWatcher, RecursiveMode, Watcher,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

pub(super) const STATE: &str = "qoder-status-state";
pub(super) const SNAPSHOT_KEY: &str = "qoder-status-snapshot";
const EVENT_LIMIT: usize = 120;
const SESSION_EVENT_LIMIT: usize = 40;
const SESSION_LIMIT: usize = 1000;
/// 同时扫描的最近会话上限，避免历史会话堆积拖慢轮询。
const SESSION_FILE_LIMIT: usize = 128;
/// Qoder 会写会话结束钩子，但异常退出可能缺失，用最后事件时间兜底推断空闲。
const ACTIVE_MS: u64 = 15 * 60 * 1000;
/// 待审批宽限期：Qoder 的 permission.requested/resolved 在审批完成后才成对落盘，
/// pending 期间只能靠「已请求未完成」的工具调用推断；自动放行的工具会立即留下
/// resolved 记录，普通工具秒级完成，超过宽限期仍未完成才视为等待用户审批。
const PERMISSION_GRACE_MS: u64 = 5_000;
const TITLE_MAX_CHARS: usize = 24;
/// 文件事件防抖：Qoder 写入一条日志可能触发多个事件，合并为一次扫描。
const WATCH_DEBOUNCE_MS: u64 = 200;
/// 事件持续不断时的最长推迟时间，避免防抖无限延后扫描。
const WATCH_MAX_WAIT_MS: u64 = 600;
/// 无活跃会话时的兜底自愈周期：Windows 文件通知在高频写入下可能合并或丢失事件，
/// 低频全量重扫保证快照最终一致（命中解析缓存，开销很小）。
const FALLBACK_SCAN_MS: u64 = 15_000;
/// 存在活跃会话（running / waiting_permission 或最近有事件）时的看门狗周期：
/// 事件偶发丢失后仍能在秒级内自动纠正，及时响应不依赖操作系统通知的可靠性。
const ACTIVE_WATCHDOG_MS: u64 = 1_000;
/// 最近活动窗口：上次事件在该窗口内的会话视为活跃，保持看门狗而非低频兜底，
/// 覆盖「刚结束 idle 后用户紧接着再次提问」的场景。
const RECENT_ACTIVE_MS: u64 = 60_000;
/// 监听尚未建立（日志目录还不存在）时的重试周期。
const RETRY_WATCH_MS: u64 = 5_000;

/// 时间阈值（宽限期 / 活跃窗口）到点的下一次唤醒时刻（epoch 毫秒，0 表示无）。
static WAKE_AT: AtomicU64 = AtomicU64::new(0);
/// 当前快照中是否存在活跃会话，决定兜底扫描采用看门狗周期还是低频周期。
static ACTIVE: AtomicBool = AtomicBool::new(false);
/// 扫描互斥：文件事件线程、兜底扫描与界面触发可能并发扫描，串行化避免快照与缓存竞态。
static SCAN_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
/// 事件线程信号通道：文件变化触发重扫，阈值更新唤醒重算等待时间。
static SIGNAL: OnceLock<Mutex<Option<mpsc::Sender<Signal>>>> = OnceLock::new();

#[derive(Clone, Copy, PartialEq, Eq)]
enum Signal {
    Changed,
    Poke,
}

/// 分段日志的解析缓存：mtime 与大小不变时复用上次解析结果。
struct FileCache {
    mtime_ms: u64,
    size: u64,
    meta: Value,
    events: Vec<Value>,
    trace: Vec<Value>,
}
static CACHE: OnceLock<Mutex<HashMap<PathBuf, FileCache>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<PathBuf, FileCache>> {
    CACHE.get_or_init(Default::default)
}

/// Qoder 数据根目录：优先 `QODER_HOME` 环境变量，否则 `~/.qoder-cn`。
pub(super) fn data_root() -> PathBuf {
    std::env::var_os("QODER_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| super::usage::home().join(".qoder-cn"))
}

/// 会话日志根目录（`<data>/logs/sessions`）。
pub(super) fn sessions_root() -> PathBuf {
    data_root().join("logs").join("sessions")
}

pub(super) fn enabled(app: &AppHandle) -> bool {
    store(app, STATE, json!({}))["enabled"] != false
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

/// 解析 ISO8601 时间戳为 epoch 毫秒。
fn parse_time(stamp: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(stamp)
        .ok()
        .map(|time| time.timestamp_millis().max(0) as u64)
}

/// 解析单个分段日志文本为（会话元数据, 事件列表, 工具生命周期 trace）。
/// 生命周期钩子映射为统一事件：`SessionStart` → `SessionStart`；
/// `SessionEnd` / `Stop` / `QueryEnd` / 顶层 `turn.finished` → `Stop`；
/// `UserPromptSubmit` / `PreToolUse` / `PostToolUse` 保留原名（工具名取自
/// `hook_name` 冒号后段），使 phase 判定与活跃会话筛选可复用现有规则。
/// trace 记录工具调用的请求 / 完成 / 回合边界，供待审批判定使用。
fn parse_segment(text: &str, session_id: &str) -> (Value, Vec<Value>, Vec<Value>) {
    let mut meta = json!({"cwd": Value::Null, "model": ""});
    // 先提取会话配置（可能出现在任意位置），保证事件能带上 cwd。
    for line in text.lines() {
        if !line.contains("session.config.loaded") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if value["type"].as_str() != Some("session.config.loaded") {
            continue;
        }
        let data = &value["data"];
        if meta["cwd"].is_null() {
            if let Some(cwd) = data["project_root"].as_str() {
                if !cwd.trim().is_empty() {
                    meta["cwd"] = json!(cwd);
                }
            }
        }
        if meta["model"].as_str().unwrap_or("").is_empty() {
            if let Some(model) = data["model"].as_str() {
                if !model.trim().is_empty() {
                    meta["model"] = json!(model);
                }
            }
        }
    }

    let mut events: Vec<Value> = Vec::new();
    let mut trace: Vec<Value> = Vec::new();
    // 同一分段文件内多个钩子可能重复触发，只保留相邻的状态切换；
    // 去重键带工具名，避免相邻的不同工具调用被误去重。
    let mut last_key = String::new();
    for (index, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let kind = value["type"].as_str().unwrap_or("");
        let data = &value["data"];
        let call_id = value["tool_call_id"].as_str().unwrap_or("");
        let time = value["ts"].as_str().and_then(parse_time).unwrap_or(0);
        // 工具生命周期 trace：requested 实时落盘；执行完成或权限解决记为 closed；
        // 回合边界清除所有未完成调用（新回合意味着旧工具已结束或被取消）。
        match kind {
            "tool.requested" if !call_id.is_empty() => trace.push(json!({"kind":"requested","id":call_id,"at":time,"toolName":data["tool_name"],"args":data["args"]})),
            "tool.execution.finished" | "permission.resolved" if !call_id.is_empty() => trace.push(json!({"kind":"closed","id":call_id})),
            "turn.started" | "turn.finished" => trace.push(json!({"kind":"boundary"})),
            _ => {}
        }
        let (name, summary, tool) = match kind {
            "hook.started" => {
                let hook = data["hook_event_name"].as_str().unwrap_or("");
                // 工具名在 hook_name 冒号后（如 "PreToolUse:WebSearch"）。
                let tool = data["hook_name"]
                    .as_str()
                    .and_then(|hook_name| hook_name.split_once(':'))
                    .map(|(_, tool)| tool.to_owned())
                    .unwrap_or_default();
                match hook {
                    "SessionStart" => ("SessionStart", "Qoder 会话已开始".to_owned(), String::new()),
                    "SessionEnd" => ("Stop", "Qoder 会话已结束".to_owned(), String::new()),
                    "Stop" | "QueryEnd" => ("Stop", "Qoder 回合已结束".to_owned(), String::new()),
                    "UserPromptSubmit" => ("UserPromptSubmit", "Qoder 收到新提问".to_owned(), String::new()),
                    "PreToolUse" | "PostToolUse" => {
                        let summary = if tool.is_empty() {
                            hook.to_owned()
                        } else {
                            format!("{hook}: {tool}")
                        };
                        (hook, summary, tool)
                    }
                    _ => continue,
                }
            }
            // 回合结束若缺失 Stop 钩子，用顶层 turn.finished 兜底，避免幽灵 running。
            "turn.finished" => ("Stop", "Qoder 回合已结束".to_owned(), String::new()),
            _ => continue,
        };
        if !call_id.is_empty() && name == "PostToolUse" {
            trace.push(json!({"kind":"closed","id":call_id}));
        }
        if matches!(name, "SessionStart" | "UserPromptSubmit" | "Stop") {
            trace.push(json!({"kind":"boundary"}));
        }
        let key = format!("{name}:{tool}");
        if key == last_key {
            continue;
        }
        last_key = key;
        let seq = value["seq"].as_u64().unwrap_or(index as u64);
        let id = format!("qoder:{session_id}:{seq}");
        let mut event = payload_event(
            &json!({}),
            name,
            session_id,
            &meta["cwd"],
            time,
            &id,
        );
        event["summary"] = json!(summary);
        event["detailProvider"] = Value::Null;
        events.push(event);
    }
    (meta, events, trace)
}

/// 文件修改时间（毫秒时间戳）。
fn file_mtime(path: &Path) -> u64 {
    fs::metadata(path)
        .ok()
        .and_then(|info| info.modified().ok())
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 由工作区目录名推导可读标题：目录名是 cwd 的转义结果（盘符后的 `:\` 变成 `--`，
/// 其余分隔符变成 `-`），转义不可逆，因此去掉盘符前缀后直接作为标题。
fn workspace_title(name: &str) -> String {
    name.split_once("--")
        .map(|(_, rest)| rest)
        .filter(|rest| !rest.is_empty())
        .unwrap_or(name)
        .to_owned()
}

/// 发现会话及其分段文件：`<root>/<workspace>/<sessionId>/segments/*.jsonl`，
/// 按会话最近修改时间降序取最近的若干个，分段文件按文件名（含时间戳）升序。
/// 同时带回工作区推导出的标题，供缺少 `session.config.loaded` 的会话兜底。
fn session_groups(root: &Path) -> Vec<(String, String, Vec<PathBuf>)> {
    let mut found: Vec<(u64, String, String, Vec<PathBuf>)> = Vec::new();
    let Ok(workspaces) = fs::read_dir(root) else {
        return Vec::new();
    };
    for workspace in workspaces.flatten() {
        let workspace_name = workspace.file_name().to_string_lossy().into_owned();
        let Ok(sessions) = fs::read_dir(workspace.path()) else {
            continue;
        };
        for session in sessions.flatten() {
            let dir = session.path();
            if !dir.is_dir() {
                continue;
            }
            let id = dir
                .file_name()
                .map(|v| v.to_string_lossy().into_owned())
                .unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let segments = dir.join("segments");
            let Ok(entries) = fs::read_dir(&segments) else {
                continue;
            };
            let mut files: Vec<(u64, PathBuf)> = Vec::new();
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file()
                    || path.extension().and_then(|v| v.to_str()) != Some("jsonl")
                {
                    continue;
                }
                files.push((file_mtime(&path), path));
            }
            if files.is_empty() {
                continue;
            }
            files.sort_by(|a, b| a.1.cmp(&b.1));
            let latest = files.iter().map(|(mtime, _)| *mtime).max().unwrap_or(0);
            let title = workspace_title(&workspace_name);
            found.push((
                latest,
                id,
                title,
                files.into_iter().map(|(_, path)| path).collect(),
            ));
        }
    }
    found.sort_by_key(|(mtime, _, _, _)| std::cmp::Reverse(*mtime));
    found.truncate(SESSION_FILE_LIMIT);
    found
        .into_iter()
        .map(|(_, id, title, files)| (id, title, files))
        .collect()
}

/// 读取（或复用缓存中的）分段日志解析结果。
fn load_segment(path: &Path, session_id: &str) -> Option<(Value, Vec<Value>, Vec<Value>)> {
    let info = fs::metadata(path).ok()?;
    let mtime_ms = info
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let size = info.len();
    let mut cache = cache().lock().unwrap();
    if let Some(hit) = cache.get(path) {
        if hit.mtime_ms == mtime_ms && hit.size == size {
            return Some((hit.meta.clone(), hit.events.clone(), hit.trace.clone()));
        }
    }
    let raw = fs::read(path).ok()?;
    let text = String::from_utf8(raw).ok()?;
    let (meta, events, trace) = parse_segment(&text, session_id);
    cache.insert(
        path.to_path_buf(),
        FileCache {
            mtime_ms,
            size,
            meta: meta.clone(),
            events: events.clone(),
            trace: trace.clone(),
        },
    );
    Some((meta, events, trace))
}

/// 按最后事件推断会话阶段：Stop 信号与尚未提问的 SessionStart 视为空闲，时间阈值兜底。
/// Qoder 在启动或恢复会话时会自动触发 SessionStart:startup，此时只是会话被打开，
/// 并没有回合在跑，不能当作运行中（否则空会话会一直占着灵动岛）。
fn resolve_phase(last_event_name: &str, last_event_at: u64) -> &'static str {
    if matches!(last_event_name, "Stop" | "SessionStart") {
        return "idle";
    }
    if last_event_at == 0 {
        return "idle";
    }
    if now().saturating_sub(last_event_at) <= ACTIVE_MS {
        "running"
    } else {
        "idle"
    }
}

/// 折叠工具生命周期 trace，返回尚未关闭（未被回合边界清空、也未被 closed）的请求。
fn open_requests(trace: &[Value]) -> Vec<&Value> {
    let mut open: Vec<&Value> = Vec::new();
    let mut closed: Vec<&str> = Vec::new();
    for entry in trace {
        match entry["kind"].as_str().unwrap_or("") {
            "boundary" => {
                open.clear();
                closed.clear();
            }
            "requested" => open.push(entry),
            "closed" => closed.push(entry["id"].as_str().unwrap_or("")),
            _ => {}
        }
    }
    open.into_iter()
        .filter(|entry| {
            let id = entry["id"].as_str().unwrap_or("");
            !closed.contains(&id)
        })
        .collect()
}

/// 按时间顺序折叠工具生命周期 trace，返回仍在等待用户审批的权限事件。
/// 审批完成（resolved）或执行完成（closed）的调用不再等待；回合边界清空历史；
/// 超过活跃窗口的陈旧请求视为进程已退出，不再提示。
fn pending_permission(trace: &[Value], cwd: &Value, session_id: &str, now_ms: u64) -> Option<Value> {
    let pending = open_requests(trace).into_iter().find(|entry| {
        let age = now_ms.saturating_sub(entry["at"].as_u64().unwrap_or(0));
        age > PERMISSION_GRACE_MS && age <= ACTIVE_MS
    })?;
    let tool = pending["toolName"].as_str().unwrap_or("Tool");
    let args = pending["args"].clone();
    let preview = args["command"]
        .as_str()
        .or_else(|| args["query"].as_str())
        .unwrap_or("");
    Some(json!({
        "id": pending["id"],
        "sessionId": session_id,
        "eventName": "PermissionRequest",
        "createdAt": pending["at"],
        "cwd": cwd,
        "toolName": tool,
        "summary": format!("PermissionRequest: {tool}"),
        "toolInputPreview": preview,
        "raw": {"tool_input": args},
    }))
}

/// 计算会话下一次由时间阈值驱动的变化时刻（epoch 毫秒，0 表示无需唤醒）：
/// 未关闭请求的宽限期到点（可能出现待审批）、活跃窗口到点（会话回空闲 / 请求过期）。
fn next_wake(trace: &[Value], phase: &str, last_event_at: u64, now_ms: u64) -> u64 {
    let mut next: Option<u64> = None;
    let mut consider = |at: u64| {
        if at > now_ms {
            next = Some(next.map_or(at, |cur| cur.min(at)));
        }
    };
    if phase != "idle" && last_event_at > 0 {
        consider(last_event_at.saturating_add(ACTIVE_MS).saturating_add(1));
    }
    for entry in open_requests(trace) {
        let at = entry["at"].as_u64().unwrap_or(0);
        if at == 0 || now_ms.saturating_sub(at) > ACTIVE_MS {
            continue;
        }
        consider(at.saturating_add(PERMISSION_GRACE_MS).saturating_add(1));
        consider(at.saturating_add(ACTIVE_MS).saturating_add(1));
    }
    next.unwrap_or(0)
}

/// 组装 Qoder 监控快照（sessions / events / heatmap 全量重建），并返回下一次时间阈值唤醒时刻。
fn build_snapshot(app: &AppHandle) -> (Value, u64) {
    let now_ms = now();
    let mut wake_at: u64 = 0;
    let state = store(app, STATE, json!({}));
    let clear_before = state["clearBefore"].as_u64().unwrap_or(0);
    let deleted: HashMap<String, u64> = state["deletedBeforeBySession"]
        .as_object()
        .map(|map| {
            map.iter()
                .filter_map(|(key, value)| value.as_u64().map(|value| (key.clone(), value)))
                .collect()
        })
        .unwrap_or_default();

    let root = sessions_root();
    let groups = session_groups(&root);
    {
        // 丢弃已删除会话文件的缓存。
        let mut cache = cache().lock().unwrap();
        cache.retain(|path, _| path.exists());
    }

    let mut sessions = Vec::new();
    for (id, fallback_title, files) in &groups {
        let mut events: Vec<Value> = Vec::new();
        let mut trace: Vec<Value> = Vec::new();
        let mut cwd = Value::Null;
        let mut model = String::new();
        let mut transcript: Option<PathBuf> = None;
        for path in files {
            let Some((meta, mut file_events, file_trace)) = load_segment(path, id) else {
                continue;
            };
            trace.extend(file_trace);
            if cwd.is_null() && !meta["cwd"].is_null() {
                cwd = meta["cwd"].clone();
            }
            if model.is_empty() {
                model = meta["model"].as_str().unwrap_or("").to_owned();
            }
            events.append(&mut file_events);
            transcript = Some(path.clone());
        }
        let Some(transcript) = transcript else {
            continue;
        };
        // 分段文件各自解析时可能缺少配置，用会话级 cwd 补齐。
        if !cwd.is_null() {
            for event in &mut events {
                if event["cwd"].is_null() {
                    event["cwd"] = cwd.clone();
                }
            }
        }
        events.retain(|event| {
            let created = event["createdAt"].as_u64().unwrap_or(0);
            if created < clear_before {
                return false;
            }
            match event["sessionId"].as_str() {
                Some(session) => !deleted
                    .get(session)
                    .is_some_and(|before| created < *before),
                None => true,
            }
        });
        events.sort_by_key(|event| std::cmp::Reverse(event["createdAt"].as_u64().unwrap_or(0)));
        events.truncate(SESSION_EVENT_LIMIT);
        let title = {
            let title = cwd
                .as_str()
                .and_then(|cwd| {
                    Path::new(cwd)
                        .file_name()
                        .map(|v| v.to_string_lossy().into_owned())
                })
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| {
                    if fallback_title.is_empty() {
                        id.clone()
                    } else {
                        fallback_title.clone()
                    }
                });
            truncate_title(&title)
        };
        let last = events.first().cloned().unwrap_or(Value::Null);
        let last_event_at = last["createdAt"].as_u64().unwrap_or(0);
        let pending = pending_permission(&trace, &cwd, id, now_ms);
        let phase = if pending.is_some() {
            "waiting_permission"
        } else {
            resolve_phase(last["eventName"].as_str().unwrap_or(""), last_event_at)
        };
        let session_wake = next_wake(&trace, phase, last_event_at, now_ms);
        if session_wake > 0 && (wake_at == 0 || session_wake < wake_at) {
            wake_at = session_wake;
        }
        sessions.push(json!({
            "id": id,
            "title": title,
            "agentType": "qoder",
            "model": model,
            "cwd": cwd,
            "transcriptPath": transcript.to_string_lossy(),
            "phase": phase,
            "lastSummary": pending.as_ref().map(|p| p["summary"].clone()).unwrap_or_else(|| last.get("summary").cloned().unwrap_or(Value::Null)),
            "lastEventAt": last_event_at,
            "pendingPermission": pending.unwrap_or(Value::Null),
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

    // heatmap 全量聚合：session 按「当天有活动的会话数」计数，工具与提问按事件名聚合。
    let mut heatmap: HashMap<String, [u64; 3]> = HashMap::new();
    for session in &sessions {
        let mut days: HashSet<String> = HashSet::new();
        for event in session["events"].as_array().unwrap_or(&Vec::new()) {
            let Some(date) = chrono::DateTime::from_timestamp_millis(
                event["createdAt"].as_u64().unwrap_or(0) as i64,
            ) else {
                continue;
            };
            let key = date
                .with_timezone(&chrono::Local)
                .format("%Y-%m-%d")
                .to_string();
            let bucket = heatmap.entry(key.clone()).or_insert([0, 0, 0]);
            if event["eventName"]
                .as_str()
                .is_some_and(|name| name == "PreToolUse" || name == "PostToolUse")
            {
                bucket[1] += 1;
            }
            if event["eventName"].as_str() == Some("UserPromptSubmit") {
                bucket[2] += 1;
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

    let active = sessions.iter().any(|session| {
        matches!(
            session["phase"].as_str(),
            Some("running") | Some("waiting_permission")
        ) || now().saturating_sub(session["lastEventAt"].as_u64().unwrap_or(0)) <= RECENT_ACTIVE_MS
    });
    ACTIVE.store(active, Ordering::Release);

    let mut current = blank();
    current["enabled"] = json!(true);
    current["receiverRunning"] = json!(true);
    current["settingsPath"] = json!(root.to_string_lossy().into_owned());
    current["sessions"] = json!(sessions);
    current["events"] = json!(events);
    current["heatmap"] = heatmap;
    (current, wake_at)
}

/// 扫描 Qoder 会话并发布快照；内容无实质变化时跳过落盘与全量广播。
pub(super) fn scan(app: &AppHandle) -> Result<Value> {
    let _guard = SCAN_LOCK.get_or_init(Default::default).lock().unwrap();
    let (next, wake_at) = build_snapshot(app);
    WAKE_AT.store(wake_at, Ordering::Release);
    // 唤醒事件线程按新的阈值重算等待时间（扫描可能来自界面操作或兜底线程）。
    kick();
    let previous = snapshot(app, "qoder");
    if comparable(&previous) == comparable(&next) {
        return Ok(previous);
    }
    publish(app, "qoder", next)
}

/// 通知事件线程重新计算等待时间或退出。
pub(super) fn kick() {
    let sender = SIGNAL.get_or_init(Default::default).lock().unwrap().clone();
    if let Some(sender) = sender {
        let _ = sender.send(Signal::Poke);
    }
}

/// 监听目标：会话日志目录；尚未创建时退到其父目录，等目录出现后再升级重建。
fn watch_target() -> Option<PathBuf> {
    let root = sessions_root();
    if root.is_dir() {
        return Some(root);
    }
    let logs = data_root().join("logs");
    if logs.is_dir() {
        return Some(logs);
    }
    let data = data_root();
    data.is_dir().then_some(data)
}

/// 为监听目标创建系统文件通知器（Windows 走 ReadDirectoryChangesW，非轮询）。
/// 除纯读取/打开外的任何事件（创建、写入、关闭、改名、删除、属性变化）都视为
/// 日志可能变化；通知器自身出错同样触发重扫，避免漏事件后长期陈旧。
fn start_watch(path: &Path, sender: mpsc::Sender<Signal>) -> Option<RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        match event {
            Ok(event) => {
                let readonly = matches!(
                    event.kind,
                    EventKind::Access(AccessKind::Read) | EventKind::Access(AccessKind::Open(_))
                );
                if !readonly {
                    let _ = sender.send(Signal::Changed);
                }
            }
            Err(_) => {
                let _ = sender.send(Signal::Changed);
            }
        }
    })
    .ok()?;
    let mode = if path == data_root() {
        RecursiveMode::NonRecursive
    } else {
        RecursiveMode::Recursive
    };
    watcher.watch(path, mode).ok()?;
    Some(watcher)
}

/// 事件驱动监控：文件通知触发重扫替代固定间隔轮询；时间阈值（待审批宽限期、
/// 活跃窗口）到点精确唤醒；两者都静止时仅以低频兜底自愈防止事件丢失。
pub(super) fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let (sender, receiver) = mpsc::channel::<Signal>();
        *SIGNAL.get_or_init(Default::default).lock().unwrap() = Some(sender.clone());
        let mut watcher: Option<RecommendedWatcher> = None;
        let mut target: Option<PathBuf> = None;
        let mut rescan = true;
        while !super::STOPPED.load(Ordering::Acquire) {
            // 监听目标变化（如日志目录刚创建）时重建通知器。
            let next = watch_target();
            if next != target {
                watcher = None;
                target = next.clone();
                if let Some(path) = next {
                    watcher = start_watch(&path, sender.clone());
                }
            }
            if rescan {
                rescan = false;
                if enabled(&app) {
                    if let Err(error) = scan(&app) {
                        eprintln!("[Qoder] {error}");
                    }
                }
            }
            let wake_at = WAKE_AT.load(Ordering::Acquire);
            let now_ms = now();
            let idle_wait = if watcher.is_none() {
                RETRY_WATCH_MS
            } else if ACTIVE.load(Ordering::Acquire) {
                ACTIVE_WATCHDOG_MS
            } else {
                FALLBACK_SCAN_MS
            };
            let wait_ms = if wake_at > now_ms {
                (wake_at - now_ms).min(idle_wait)
            } else {
                idle_wait
            };
            match receiver.recv_timeout(Duration::from_millis(wait_ms.max(1))) {
                Ok(Signal::Changed) => {
                    // 防抖：等待写入静默或达到最长等待上限后合并为一次扫描。
                    let started = Instant::now();
                    let mut last = started;
                    loop {
                        let elapsed = started.elapsed().as_millis() as u64;
                        let quiet = last.elapsed().as_millis() as u64;
                        if quiet >= WATCH_DEBOUNCE_MS || elapsed >= WATCH_MAX_WAIT_MS {
                            break;
                        }
                        let remain = (WATCH_DEBOUNCE_MS - quiet)
                            .min(WATCH_MAX_WAIT_MS - elapsed)
                            .max(1);
                        match receiver.recv_timeout(Duration::from_millis(remain)) {
                            Ok(Signal::Changed) => last = Instant::now(),
                            Ok(Signal::Poke) => {}
                            Err(mpsc::RecvTimeoutError::Timeout) => {}
                            Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        }
                    }
                    rescan = true;
                }
                Ok(Signal::Poke) => {}
                // 阈值到点或兜底自愈到点：重扫一次。
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    rescan = true;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });
}

/// 去掉动态字段后的内容视图，用于快照比较。
fn comparable(value: &Value) -> Value {
    let mut clone = value.clone();
    if let Some(object) = clone.as_object_mut() {
        object.remove("updatedAt");
        object.remove("revision");
    }
    clone
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEGMENT: &str = concat!(
        "{\"ts\":\"2026-12-16T17:32:39.525+08:00\",\"seq\":1,\"level\":\"info\",\"type\":\"session.config.loaded\",\"turn_id\":\"s-1\",\"data\":{\"project_root\":\"C:\\\\work\\\\demo\",\"model\":\"\"}}\n",
        "{\"ts\":\"2026-12-16T17:32:40.000+08:00\",\"seq\":2,\"level\":\"info\",\"type\":\"hook.started\",\"turn_id\":\"s-1\",\"data\":{\"hook_event_name\":\"SessionStart\",\"hook_name\":\"SessionStart:startup\",\"display_text\":\"metrics-SessionStart\"}}\n",
        "{\"ts\":\"2026-12-16T17:32:40.100+08:00\",\"seq\":3,\"level\":\"info\",\"type\":\"hook.started\",\"turn_id\":\"s-1\",\"data\":{\"hook_event_name\":\"SessionStart\",\"hook_name\":\"SessionStart:startup\",\"display_text\":\"codebase-session-start\"}}\n",
        "{\"ts\":\"2026-12-16T17:34:22.000+08:00\",\"seq\":4,\"level\":\"info\",\"type\":\"hook.started\",\"turn_id\":\"s-1\",\"data\":{\"hook_event_name\":\"SessionEnd\",\"hook_name\":\"SessionEnd:other\",\"display_text\":\"metrics-SessionEnd\"}}\n",
    );

    #[test]
    fn parses_segment_metadata() {
        let (meta, _, _) = parse_segment(SEGMENT, "s-1");
        assert_eq!(meta["cwd"], "C:\\work\\demo");
        assert_eq!(meta["model"], "");
    }

    #[test]
    fn maps_lifecycle_hooks_and_dedupes() {
        let (_, events, _) = parse_segment(SEGMENT, "s-1");
        let names: Vec<&str> = events
            .iter()
            .map(|event| event["eventName"].as_str().unwrap())
            .collect();
        // 重复的 SessionStart 钩子只保留一次
        assert_eq!(names, vec!["SessionStart", "Stop"]);
        assert_eq!(events[0]["summary"], "Qoder 会话已开始");
        assert_eq!(events[0]["sessionId"], "s-1");
        assert_eq!(events[1]["summary"], "Qoder 会话已结束");
        assert!(events[0]["createdAt"].as_u64().unwrap() > 0);
    }

    const TURN_SEGMENT: &str = concat!(
        "{\"ts\":\"2026-12-16T18:00:00.000+08:00\",\"seq\":1,\"type\":\"hook.started\",\"data\":{\"hook_event_name\":\"UserPromptSubmit\",\"hook_name\":\"UserPromptSubmit\"}}\n",
        "{\"ts\":\"2026-12-16T18:00:01.000+08:00\",\"seq\":2,\"type\":\"hook.started\",\"data\":{\"hook_event_name\":\"PreToolUse\",\"hook_name\":\"PreToolUse:WebSearch\"}}\n",
        "{\"ts\":\"2026-12-16T18:00:02.000+08:00\",\"seq\":3,\"type\":\"hook.started\",\"data\":{\"hook_event_name\":\"PreToolUse\",\"hook_name\":\"PreToolUse:Read\"}}\n",
        "{\"ts\":\"2026-12-16T18:00:03.000+08:00\",\"seq\":4,\"type\":\"hook.started\",\"data\":{\"hook_event_name\":\"PostToolUse\",\"hook_name\":\"PostToolUse:Read\"}}\n",
        "{\"ts\":\"2026-12-16T18:00:04.000+08:00\",\"seq\":5,\"type\":\"hook.started\",\"data\":{\"hook_event_name\":\"Stop\",\"hook_name\":\"Stop\"}}\n",
        "{\"ts\":\"2026-12-16T18:00:04.100+08:00\",\"seq\":6,\"type\":\"turn.finished\",\"data\":{}}\n",
    );

    #[test]
    fn maps_turn_hooks_and_tool_events() {
        let (_, events, _) = parse_segment(TURN_SEGMENT, "s-2");
        let names: Vec<&str> = events
            .iter()
            .map(|event| event["eventName"].as_str().unwrap())
            .collect();
        // 相邻的不同工具调用不去重；turn.finished 与相邻的 hook Stop 去重
        assert_eq!(
            names,
            vec!["UserPromptSubmit", "PreToolUse", "PreToolUse", "PostToolUse", "Stop"]
        );
        assert_eq!(events[0]["summary"], "Qoder 收到新提问");
        assert_eq!(events[1]["summary"], "PreToolUse: WebSearch");
        assert_eq!(events[2]["summary"], "PreToolUse: Read");
        assert_eq!(events[4]["summary"], "Qoder 回合已结束");
        // 回合结束信号使会话回到 idle，不再依赖 15 分钟兜底
        let last = events.last().unwrap();
        assert_eq!(
            resolve_phase(
                last["eventName"].as_str().unwrap(),
                last["createdAt"].as_u64().unwrap()
            ),
            "idle"
        );
    }

    #[test]
    fn turn_finished_alone_falls_back_to_stop() {
        let text = "{\"ts\":\"2026-12-16T18:00:04.100+08:00\",\"seq\":9,\"type\":\"turn.finished\",\"data\":{}}\n";
        let (_, events, _) = parse_segment(text, "s-3");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["eventName"], "Stop");
        assert_eq!(events[0]["summary"], "Qoder 回合已结束");
    }

    #[test]
    fn resolves_phase() {
        assert_eq!(resolve_phase("Stop", 1), "idle");
        // 启动/恢复会话自动触发的 SessionStart 不代表有回合在跑，空会话保持空闲下岛
        assert_eq!(resolve_phase("SessionStart", now()), "idle");
        assert_eq!(resolve_phase("SessionStart", 0), "idle");
        // 用户提问后进入运行中，超过活跃窗口兜底回到空闲
        assert_eq!(resolve_phase("UserPromptSubmit", now()), "running");
        assert_eq!(resolve_phase("UserPromptSubmit", 0), "idle");
        assert_eq!(
            resolve_phase("PreToolUse", now() - ACTIVE_MS - 1),
            "idle"
        );
    }

    #[test]
    fn traces_tool_lifecycle() {
        let text = concat!(
            "{\"ts\":\"2026-12-16T18:00:01.000+08:00\",\"seq\":2,\"type\":\"tool.requested\",\"tool_call_id\":\"c1\",\"data\":{\"tool_name\":\"WebSearch\",\"args\":{\"query\":\"q\"}}}\n",
            "{\"ts\":\"2026-12-16T18:00:02.000+08:00\",\"seq\":3,\"type\":\"permission.resolved\",\"tool_call_id\":\"c1\",\"data\":{\"allowed\":true}}\n",
            "{\"ts\":\"2026-12-16T18:00:03.000+08:00\",\"seq\":4,\"type\":\"hook.started\",\"tool_call_id\":\"c2\",\"data\":{\"hook_event_name\":\"PostToolUse\",\"hook_name\":\"PostToolUse:Read\"}}\n",
            "{\"ts\":\"2026-12-16T18:00:04.000+08:00\",\"seq\":5,\"type\":\"hook.started\",\"data\":{\"hook_event_name\":\"Stop\",\"hook_name\":\"Stop\"}}\n",
        );
        let (_, _, trace) = parse_segment(text, "s-4");
        let kinds: Vec<&str> = trace.iter().map(|e| e["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, vec!["requested", "closed", "closed", "boundary"]);
        assert_eq!(trace[0]["id"], "c1");
        assert_eq!(trace[0]["toolName"], "WebSearch");
        assert_eq!(trace[0]["args"]["query"], "q");
        assert!(trace[0]["at"].as_u64().unwrap() > 0);
        assert_eq!(trace[2]["id"], "c2");
    }

    #[test]
    fn pending_permission_waits_only_for_unresolved_calls() {
        let now = now();
        let request = json!({"kind":"requested","id":"c1","at":now - 10_000,"toolName":"WebSearch","args":{"query":"q"}});
        // 超过宽限期仍未完成 → 等待审批，并带查询预览供卡片展示
        let pending = pending_permission(&[request.clone()], &json!("D:\\test"), "s-1", now).unwrap();
        assert_eq!(pending["id"], "c1");
        assert_eq!(pending["eventName"], "PermissionRequest");
        assert_eq!(pending["toolName"], "WebSearch");
        assert_eq!(pending["toolInputPreview"], "q");
        assert_eq!(pending["raw"]["tool_input"]["query"], "q");
        assert_eq!(pending["cwd"], "D:\\test");
        // 宽限期内 → 视为普通工具执行，不提示
        let fresh = json!({"kind":"requested","id":"c2","at":now - 1_000,"toolName":"Read","args":{}});
        assert!(pending_permission(&[fresh], &Value::Null, "s-1", now).is_none());
        // 执行完成或权限解决 → 不再等待
        let closed = json!({"kind":"closed","id":"c1"});
        assert!(pending_permission(&[request.clone(), closed], &Value::Null, "s-1", now).is_none());
        // 回合边界清空未完成调用
        let boundary = json!({"kind":"boundary"});
        assert!(pending_permission(&[request.clone(), boundary], &Value::Null, "s-1", now).is_none());
        // 超过活跃窗口的陈旧请求 → 视为进程已退出，不提示
        let stale = json!({"kind":"requested","id":"c3","at":now - ACTIVE_MS - 10_000,"toolName":"WebSearch","args":{}});
        assert!(pending_permission(&[stale], &Value::Null, "s-1", now).is_none());
    }

    #[test]
    fn schedules_wakes_for_grace_period_and_active_window() {
        let now_ms = 10_000_000;
        // 宽限期未到：安排在宽限期结束的下一毫秒唤醒，让待审批及时出现
        let fresh = json!({"kind":"requested","id":"t1","at":now_ms - 1_000,"toolName":"Bash","args":{}});
        assert_eq!(
            next_wake(&[fresh], "running", now_ms - 1_000, now_ms),
            now_ms - 1_000 + PERMISSION_GRACE_MS + 1
        );
        // 宽限期已过：下一次唤醒是活跃窗口到期（等待审批过期、会话回空闲）
        let waiting = json!({"kind":"requested","id":"t1","at":now_ms - PERMISSION_GRACE_MS - 10,"toolName":"Bash","args":{}});
        assert_eq!(
            next_wake(&[waiting], "waiting_permission", now_ms - PERMISSION_GRACE_MS - 10, now_ms),
            now_ms - PERMISSION_GRACE_MS - 10 + ACTIVE_MS + 1
        );
        // 空闲且无未关闭请求：无需时间唤醒
        assert_eq!(next_wake(&[], "idle", 0, now_ms), 0);
        // 已超过活跃窗口的陈旧请求：不再安排唤醒
        let stale = json!({"kind":"requested","id":"t1","at":now_ms - ACTIVE_MS - 10,"toolName":"Bash","args":{}});
        assert_eq!(next_wake(&[stale], "idle", now_ms - ACTIVE_MS - 10, now_ms), 0);
        // 请求已关闭：不再为它安排宽限期唤醒
        let closed = json!({"kind":"closed","id":"t1"});
        let fresh = json!({"kind":"requested","id":"t1","at":now_ms - 1_000,"toolName":"Bash","args":{}});
        assert_eq!(next_wake(&[fresh, closed], "idle", 0, now_ms), 0);
    }

    #[test]
    fn derives_workspace_title() {
        // 工作区目录名是 cwd 的转义结果，去掉盘符前缀后作为回退标题
        assert_eq!(workspace_title("C--Users-saipeng"), "Users-saipeng");
        assert_eq!(
            workspace_title("D--All-Qoder-Qoder-CN"),
            "All-Qoder-Qoder-CN"
        );
        assert_eq!(workspace_title("plain"), "plain");
    }
}
