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

//! DeepSeek Harness（DSH）会话监控：扫描 `~/.dsh/sessions` 下的会话 JSONL
//!（可能为 zstd 压缩），解析用户提问 / Agent 回复 / 工具调用 / 回合结束事件，
//! 与 Claude Code / Codex / Trae 一致组装统一 CLI 快照供面板与上岛通知使用。

use super::{blank, now, payload_event, publish, snapshot, store, AppHandle, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

pub(super) const STATE: &str = "dsh-status-state";
pub(super) const SNAPSHOT_KEY: &str = "dsh-status-snapshot";
const EVENT_LIMIT: usize = 120;
const SESSION_EVENT_LIMIT: usize = 40;
const SESSION_LIMIT: usize = 1000;
/// 同时扫描的最近会话文件上限，避免历史会话堆积拖慢轮询。
const SESSION_FILE_LIMIT: usize = 64;
/// DSH 没有回合结束以外的离线信号，用最后事件时间推断空闲。
const ACTIVE_MS: u64 = 15 * 60 * 1000;
const TITLE_MAX_CHARS: usize = 24;

/// 会话文件的解析缓存：mtime 与大小不变时复用上次解析结果。
struct FileCache {
    mtime_ms: u64,
    size: u64,
    meta: Value,
    events: Vec<Value>,
}
static CACHE: OnceLock<Mutex<HashMap<PathBuf, FileCache>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<PathBuf, FileCache>> {
    CACHE.get_or_init(Default::default)
}

/// DSH 数据根目录：优先 `DSH_HOME` 环境变量，否则 `~/.dsh`。
pub(super) fn data_root() -> PathBuf {
    std::env::var_os("DSH_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| super::usage::home().join(".dsh"))
}

/// 会话根目录（`<data>/sessions/<workspace>/<sessionId>/session.v4.jsonl[.zstd]`）。
pub(super) fn sessions_root() -> PathBuf {
    data_root().join("sessions")
}

pub(super) fn enabled(app: &AppHandle) -> bool {
    store(app, STATE, json!({}))["enabled"] != false
}

/// 事件驱动监控：会话目录的写入事件触发扫描，替代固定周期轮询。
///
/// 监听目录缺失时由引擎退到父目录并按重试节奏重建；兜底节奏仅用于自愈。
pub(super) fn watch(app: AppHandle) -> super::watch::WatchHandle {
    let monitor = app.clone();
    super::watch::spawn(
        || vec![sessions_root()],
        move |_| {
            if !enabled(&monitor) {
                return;
            }
            if let Err(error) = scan(&monitor) {
                eprintln!("[DSH] {error}");
            }
        },
    )
}

/// 读取会话文件内容：zstd 帧（magic 0x28 B5 2F FD）解压，否则按明文 UTF-8 处理。
fn decode_session(raw: &[u8]) -> Option<String> {
    if raw.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]) {
        let mut out = Vec::new();
        zstd::stream::read::Decoder::new(raw)
            .ok()?
            .read_to_end(&mut out)
            .ok()?;
        String::from_utf8(out).ok()
    } else {
        String::from_utf8(raw.to_vec()).ok()
    }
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

/// 拼接消息 content 数组中的 text 块，作为消息正文。
fn content_text(content: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    for item in content.as_array().cloned().unwrap_or_default() {
        if item["type"].as_str() == Some("text") {
            if let Some(text) = item["text"].as_str() {
                if !text.trim().is_empty() {
                    parts.push(text.trim().to_owned());
                }
            }
        }
    }
    parts.join("\n")
}

/// 解析单个会话 JSONL 文本为（会话元数据, 事件列表）。
/// 事件名对齐 Claude Code 语义：UserPromptSubmit / AssistantMessage /
/// PreToolUse / PostToolUse / Stop，使 kind 与 phase 判定可复用现有规则。
fn parse_session(text: &str, fallback_id: &str) -> (Value, Vec<Value>) {
    let mut meta = json!({"id": fallback_id, "cwd": Value::Null, "title": "", "model": ""});
    let mut events: Vec<Value> = Vec::new();
    let mut tool_names: HashMap<String, String> = HashMap::new();
    for (index, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let kind = value["type"].as_str().unwrap_or("");
        let seq = value["seq"].as_u64().unwrap_or(index as u64);
        let time = value["time"]
            .as_u64()
            .or_else(|| value["createdAt"].as_u64())
            .unwrap_or(0);
        let data = &value["data"];
        match kind {
            "session" => {
                if let Some(id) = value["id"].as_str() {
                    meta["id"] = json!(id);
                }
                if !value["cwd"].is_null() {
                    meta["cwd"] = value["cwd"].clone();
                }
            }
            "session/title" => {
                if let Some(title) = data["title"].as_str() {
                    meta["title"] = json!(truncate_title(title));
                }
            }
            "model/selection" => {
                if let Some(model) = data["model"].as_str() {
                    meta["model"] = json!(model);
                }
            }
            "request/context" => {
                if meta["model"].as_str().unwrap_or("").is_empty() {
                    if let Some(model) = data["model"].as_str() {
                        meta["model"] = json!(model);
                    }
                }
            }
            "user/message" => {
                let text = content_text(&data["content"]);
                if text.is_empty() {
                    continue;
                }
                let id = format!("dsh:{}:{}", meta["id"].as_str().unwrap_or(fallback_id), seq);
                events.push(payload_event(
                    &json!({"prompt": text}),
                    "UserPromptSubmit",
                    meta["id"].as_str().unwrap_or(fallback_id),
                    &meta["cwd"],
                    time,
                    &id,
                ));
            }
            "assistant/message" => {
                let text = content_text(&data["message"]["content"]);
                if text.is_empty() {
                    continue;
                }
                let id = format!("dsh:{}:{}", meta["id"].as_str().unwrap_or(fallback_id), seq);
                let mut event = payload_event(
                    &json!({"last_assistant_message": text}),
                    "AssistantMessage",
                    meta["id"].as_str().unwrap_or(fallback_id),
                    &meta["cwd"],
                    time,
                    &id,
                );
                event["detailProvider"] = Value::Null;
                events.push(event);
            }
            "tool/call" => {
                let name = data["name"].as_str().unwrap_or("tool").to_owned();
                let call_id = data["callId"].as_str().unwrap_or("").to_owned();
                if !call_id.is_empty() {
                    tool_names.insert(call_id, name.clone());
                }
                let id = format!("dsh:{}:{}", meta["id"].as_str().unwrap_or(fallback_id), seq);
                let mut event = payload_event(
                    &json!({"tool_name": name, "tool_input": data["arguments"].clone()}),
                    "PreToolUse",
                    meta["id"].as_str().unwrap_or(fallback_id),
                    &meta["cwd"],
                    time,
                    &id,
                );
                event["summary"] = json!(format!("PreToolUse: {}", event["toolName"].as_str().unwrap_or("tool")));
                event["detailProvider"] = Value::Null;
                events.push(event);
            }
            "tool/result" => {
                let call_id = data["toolCallId"].as_str().unwrap_or("");
                let name = tool_names.get(call_id).cloned().unwrap_or_default();
                let text = content_text(&data["message"]["content"]);
                let id = format!("dsh:{}:{}", meta["id"].as_str().unwrap_or(fallback_id), seq);
                let mut event = payload_event(
                    &json!({"tool_name": name, "tool_result": text}),
                    "PostToolUse",
                    meta["id"].as_str().unwrap_or(fallback_id),
                    &meta["cwd"],
                    time,
                    &id,
                );
                event["summary"] = json!(format!("PostToolUse: {}", event["toolName"].as_str().unwrap_or("tool")));
                event["detailProvider"] = Value::Null;
                events.push(event);
            }
            "turn/end" => {
                let reason = data["reason"]["kind"].as_str().unwrap_or("completed");
                let id = format!("dsh:{}:{}", meta["id"].as_str().unwrap_or(fallback_id), seq);
                let mut event = payload_event(
                    &json!({}),
                    "Stop",
                    meta["id"].as_str().unwrap_or(fallback_id),
                    &meta["cwd"],
                    time,
                    &id,
                );
                event["summary"] = json!(format!("Stop: {reason}"));
                event["detailProvider"] = Value::Null;
                events.push(event);
            }
            _ => {}
        }
    }
    (meta, events)
}

/// 发现会话文件：`<root>/<workspace>/<sessionId>/session.v4.jsonl[.zstd]`，
/// 按修改时间降序取最近的若干个。
fn session_files(root: &Path) -> Vec<PathBuf> {
    let mut files: Vec<(u64, PathBuf)> = Vec::new();
    let Ok(workspaces) = fs::read_dir(root) else {
        return Vec::new();
    };
    for workspace in workspaces.flatten() {
        let Ok(sessions) = fs::read_dir(workspace.path()) else {
            continue;
        };
        for session in sessions.flatten() {
            let Ok(entries) = fs::read_dir(session.path()) else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name != "session.v4.jsonl" && name != "session.v4.jsonl.zstd" {
                    continue;
                }
                let Ok(info) = entry.metadata() else {
                    continue;
                };
                let mtime_ms = info
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                files.push((mtime_ms, entry.path()));
            }
        }
    }
    files.sort_by_key(|(mtime, _)| std::cmp::Reverse(*mtime));
    files.truncate(SESSION_FILE_LIMIT);
    files.into_iter().map(|(_, path)| path).collect()
}

/// 读取（或复用缓存中的）会话解析结果。
fn load_session(path: &Path) -> Option<(Value, Vec<Value>)> {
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
            return Some((hit.meta.clone(), hit.events.clone()));
        }
    }
    let raw = fs::read(path).ok()?;
    let text = decode_session(&raw)?;
    let fallback_id = path
        .parent()
        .and_then(Path::file_name)
        .map(|v| v.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (meta, events) = parse_session(&text, &fallback_id);
    cache.insert(
        path.to_path_buf(),
        FileCache {
            mtime_ms,
            size,
            meta: meta.clone(),
            events: events.clone(),
        },
    );
    Some((meta, events))
}

/// 按最后事件推断会话阶段：Stop 信号优先，时间阈值兜底。
fn resolve_phase(last_event_name: &str, last_event_at: u64) -> &'static str {
    if last_event_name == "Stop" {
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

/// 组装 DSH 监控快照（sessions / events / heatmap 全量重建）。
fn build_snapshot(app: &AppHandle) -> Value {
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
    let files = session_files(&root);
    {
        // 丢弃已删除会话文件的缓存。
        let mut cache = cache().lock().unwrap();
        cache.retain(|path, _| path.exists());
    }

    let mut sessions = Vec::new();
    for path in &files {
        let Some((meta, mut events)) = load_session(path) else {
            continue;
        };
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
        let id = meta["id"].as_str().unwrap_or("").to_owned();
        if id.is_empty() {
            continue;
        }
        let title = {
            let title = meta["title"].as_str().unwrap_or("").trim();
            if !title.is_empty() {
                title.to_owned()
            } else {
                meta["cwd"]
                    .as_str()
                    .and_then(|cwd| {
                        Path::new(cwd)
                            .file_name()
                            .map(|v| v.to_string_lossy().into_owned())
                    })
                    .unwrap_or_else(|| id.clone())
            }
        };
        let last = events.first().cloned().unwrap_or(Value::Null);
        let last_event_at = last["createdAt"].as_u64().unwrap_or(0);
        sessions.push(json!({
            "id": id,
            "title": title,
            "agentType": "dsh",
            "model": meta["model"].as_str().unwrap_or(""),
            "cwd": meta["cwd"],
            "transcriptPath": path.to_string_lossy(),
            "phase": resolve_phase(last["eventName"].as_str().unwrap_or(""), last_event_at),
            "lastSummary": last.get("summary").cloned().unwrap_or(Value::Null),
            "lastEventAt": last_event_at,
            "pendingPermission": Value::Null,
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
        let mut days: std::collections::HashSet<String> = std::collections::HashSet::new();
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
    current["settingsPath"] = json!(root.to_string_lossy().into_owned());
    current["sessions"] = json!(sessions);
    current["events"] = json!(events);
    current["heatmap"] = heatmap;
    current
}

/// 扫描 DSH 会话并发布快照；内容无实质变化时跳过落盘与全量广播（S-11）。
pub(super) fn scan(app: &AppHandle) -> Result<Value> {
    let next = build_snapshot(app);
    let previous = snapshot(app, "dsh");
    if comparable(&previous) == comparable(&next) {
        return Ok(previous);
    }
    publish(app, "dsh", next)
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

    const SESSION: &str = concat!(
        "{\"type\":\"session\",\"version\":4,\"id\":\"s-1\",\"createdAt\":1000,\"cwd\":\"C:\\\\work\\\\demo\"}\n",
        "{\"type\":\"session/title\",\"seq\":1,\"time\":1001,\"data\":{\"title\":\"修复登录页问题的长标题需要截断显示还有更多内容才够长\"}}\n",
        "{\"type\":\"model/selection\",\"seq\":2,\"time\":1002,\"data\":{\"provider\":\"deepseek-account\",\"model\":\"deepseek-v4-flash\"}}\n",
        "{\"type\":\"user/message\",\"seq\":3,\"time\":1003,\"data\":{\"content\":[{\"type\":\"text\",\"text\":\"帮我修复登录页\"}]}}\n",
        "{\"type\":\"tool/call\",\"seq\":4,\"time\":1004,\"data\":{\"turn\":1,\"step\":1,\"callId\":\"call-1\",\"name\":\"Read\",\"arguments\":\"{\\\"file_path\\\":\\\"a.ts\\\"}\"}}\n",
        "{\"type\":\"tool/result\",\"seq\":5,\"time\":1005,\"data\":{\"turn\":1,\"step\":1,\"toolCallId\":\"call-1\",\"message\":{\"role\":\"tool\",\"content\":[{\"type\":\"text\",\"text\":\"文件内容\"}]}}}\n",
        "{\"type\":\"assistant/message\",\"seq\":6,\"time\":1006,\"data\":{\"turn\":1,\"step\":1,\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"reasoning\",\"text\":\"想一想\"},{\"type\":\"text\",\"text\":\"已修复登录页\"}]}}}\n",
        "{\"type\":\"turn/end\",\"seq\":7,\"time\":1007,\"data\":{\"turn\":1,\"reason\":{\"kind\":\"completed\"}}}\n",
    );

    #[test]
    fn parses_session_metadata() {
        let (meta, _) = parse_session(SESSION, "fallback");
        assert_eq!(meta["id"], "s-1");
        assert_eq!(meta["cwd"], "C:\\work\\demo");
        assert_eq!(meta["model"], "deepseek-v4-flash");
        // 标题超过 24 字符需截断并补省略号
        assert!(meta["title"].as_str().unwrap().ends_with('…'));
    }

    #[test]
    fn maps_events_to_cli_names() {
        let (_, events) = parse_session(SESSION, "fallback");
        let names: Vec<&str> = events
            .iter()
            .map(|event| event["eventName"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            vec![
                "UserPromptSubmit",
                "PreToolUse",
                "PostToolUse",
                "AssistantMessage",
                "Stop"
            ]
        );
        let prompt = &events[0];
        assert_eq!(prompt["summary"], "帮我修复登录页");
        assert_eq!(prompt["sessionId"], "s-1");
        let tool = &events[1];
        assert_eq!(tool["toolName"], "Read");
        assert_eq!(tool["summary"], "PreToolUse: Read");
        let result = &events[2];
        assert_eq!(result["toolName"], "Read");
        assert_eq!(result["summary"], "PostToolUse: Read");
        assert_eq!(events[4]["summary"], "Stop: completed");
    }

    #[test]
    fn decodes_zstd_frame() {
        let raw = zstd::encode_all(&b"{\"type\":\"session\"}"[..], 0).unwrap();
        assert_eq!(decode_session(&raw).unwrap(), "{\"type\":\"session\"}");
        assert_eq!(
            decode_session(b"{\"type\":\"session\"}").unwrap(),
            "{\"type\":\"session\"}"
        );
    }

    #[test]
    fn resolves_phase() {
        assert_eq!(resolve_phase("Stop", 1), "idle");
        assert_eq!(resolve_phase("UserPromptSubmit", 0), "idle");
        assert_eq!(resolve_phase("UserPromptSubmit", now()), "running");
    }
}
