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

//! 腾讯云实时语音识别直连客户端：HMAC-SHA1 签名、WebSocket 会话与事件转发。
//!
//! 签名算法遵循腾讯云实时语音识别 WebSocket 协议：对除 signature 外的所有
//! 查询参数按字典序拼接 `host/asr/v2/<appid>?k=v&...` 原文，使用 SecretKey
//! 做 HMAC-SHA1 后 base64 编码，再 URL 编码后追加到请求地址。
//! 密钥仅存在于本进程内存与前端本地配置，不经由中转服务器。

use crate::shared::Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::{SinkExt, StreamExt};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha1::Sha1;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::net::TcpStream;
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};

/// WebSocket 服务地址（host 与签名原文保持一致）。
const HOST: &str = "asr.cloud.tencent.com";
/// 请求路径前缀（含 appid 占位）。
const PATH_PREFIX: &str = "/asr/v2/";
/// 并发会话上限，防止失控的窗口反复建立连接。
const MAX_SESSIONS: usize = 64;

type WsStream = WebSocketStream<MaybeTlsStream<TcpStream>>;
type WsSink = Arc<tokio::sync::Mutex<futures_util::stream::SplitSink<WsStream, Message>>>;

struct Session {
    /// 连接建立后填入；预占阶段为 None。
    sink: Option<WsSink>,
    /// 会话取消信号：stop 时置 true，事件循环随即结束。
    cancel: tokio::sync::watch::Sender<bool>,
}

static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();

/// 直连会话配置（密钥由前端本地配置透传，不出进程）。
#[derive(Debug, Clone, PartialEq)]
struct SessionConfig {
    app_id: String,
    secret_id: String,
    secret_key: String,
    /// 识别语言，映射到 engine_model_type。
    language: String,
}

impl SessionConfig {
    fn from_value(value: &Value) -> Result<Self> {
        let field = |name: &str| -> Result<String> {
            value[name]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .ok_or(format!("Missing tencent stt credential: {name}"))
        };
        Ok(Self {
            app_id: field("appId")?,
            secret_id: field("secretId")?,
            secret_key: field("secretKey")?,
            language: value["language"]
                .as_str()
                .unwrap_or("zh-CN")
                .trim()
                .to_owned(),
        })
    }

    /// 语言到腾讯引擎模型类型的映射；未知语言回退中文通用引擎。
    fn engine_model_type(&self) -> &'static str {
        match self.language.as_str() {
            "en-US" => "16k_en",
            _ => "16k_zh",
        }
    }
}

/// 查询参数值的 URL 编码（RFC 3986 非保留字符不编码）。
fn encode_value(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

/// 构造签名后的完整 wss 连接地址。
///
/// # 参数
/// - `config` - 直连会话配置（appid 与密钥）
/// - `timestamp` - 当前 UNIX 时间戳（秒），由调用方提供便于测试
/// - `nonce` - 随机正整数
/// - `voice_id` - 音频流唯一标识（每次连接重新生成）
///
/// # 返回
/// 已附加 signature 参数的 wss 地址
fn build_signed_url(config: &SessionConfig, timestamp: u64, nonce: u64, voice_id: &str) -> String {
    let expired = timestamp + 3600;
    let mut params: Vec<(&str, String)> = vec![
        ("engine_model_type", config.engine_model_type().to_owned()),
        ("expired", expired.to_string()),
        ("needvad", "1".to_owned()),
        ("nonce", nonce.to_string()),
        ("secretid", config.secret_id.clone()),
        ("timestamp", timestamp.to_string()),
        ("voice_format", "1".to_owned()),
        ("voice_id", voice_id.to_owned()),
    ];
    params.sort_by(|left, right| left.0.cmp(right.0));
    let query = params
        .iter()
        .map(|(key, value)| format!("{key}={}", encode_value(value)))
        .collect::<Vec<_>>()
        .join("&");
    let source = format!("{HOST}{PATH_PREFIX}{}?{query}", config.app_id);
    let mut mac = Hmac::<Sha1>::new_from_slice(config.secret_key.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(source.as_bytes());
    let signature = STANDARD.encode(mac.finalize().into_bytes());
    format!("wss://{source}&signature={}", encode_value(&signature))
}

fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    SESSIONS.get_or_init(Default::default)
}

fn emit_event(app: &AppHandle, owner: &str, channel: &str, event: Value) {
    let Some(window) = app.get_webview_window(owner) else {
        return;
    };
    let _ = window.emit("eisland-ipc", json!({"channel": channel, "args": [event]}));
}

fn remove_session(id: &str) -> Option<Session> {
    sessions().lock().unwrap().remove(id)
}

/// 在会话表中原子预占会话位：重复 id 或超出并发上限时返回错误。
fn reserve_session(
    sessions: &mut HashMap<String, Session>,
    id: &str,
    cancel: tokio::sync::watch::Sender<bool>,
) -> Result<()> {
    if sessions.contains_key(id) {
        return Err("Duplicate stt session".into());
    }
    if sessions.len() >= MAX_SESSIONS {
        return Err("Too many concurrent stt sessions".into());
    }
    sessions.insert(
        id.to_owned(),
        Session {
            sink: None,
            cancel,
        },
    );
    Ok(())
}

/// 建立腾讯云实时语音识别会话：签名握手后进入事件转发循环。
///
/// # 参数
/// - `app` - 应用句柄（用于事件回推）
/// - `owner` - 发起窗口（agent-voice-input 或 main）
/// - `args` - `[sessionId, {appId, secretId, secretKey, language}]`
pub async fn start(app: &AppHandle, owner: &str, args: &[Value]) -> Result<Value> {
    let id = args
        .first()
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 200)
        .ok_or("Missing stt session id")?
        .to_owned();
    let config = SessionConfig::from_value(args.get(1).unwrap_or(&Value::Null))?;

    // 先在锁内完成查重、限额与占位：并发 start 同一会话时只有一个能成功，
    // 避免两个连接都通过检查后互相覆盖会话表项。
    let (cancel, mut cancelled) = tokio::sync::watch::channel(false);
    reserve_session(&mut sessions().lock().unwrap(), &id, cancel.clone())?;

    let voice_id = uuid::Uuid::new_v4().to_string();
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let nonce = rand::random::<u32>() as u64;
    let url = build_signed_url(&config, timestamp, nonce, &voice_id);

    // 连接超时 15s：网络黑洞时快速失败并向前端返回明确错误，而非永久挂起
    let connected = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        connect_async(url.as_str()),
    )
    .await;
    let (stream, _response) = match connected {
        Ok(Ok(pair)) => pair,
        Ok(Err(error)) => {
            remove_session(&id);
            return Err(format!("连接腾讯云语音识别失败：{error}"));
        }
        Err(_) => {
            remove_session(&id);
            return Err("连接腾讯云语音识别超时（15秒），请检查网络".into());
        }
    };
    let (sink, mut stream) = stream.split();

    let event_channel = format!("stt:tencent:event:{id}");
    {
        let mut sessions = sessions().lock().unwrap();
        let Some(session) = sessions.get_mut(&id) else {
            // 连接期间前端已停止该会话，放弃本次连接
            return Err("stt session stopped before connected".into());
        };
        session.sink = Some(Arc::new(tokio::sync::Mutex::new(sink)));
    }

    let app = app.clone();
    let owner = owner.to_owned();
    let session_id = id.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let message = tokio::select! {
                biased;
                _ = cancelled.changed() => None,
                message = stream.next() => message,
            };
            let message = match message {
                Some(Ok(message)) => message,
                Some(Err(error)) => {
                    emit_event(
                        &app,
                        &owner,
                        &event_channel,
                        json!({"type": "error", "text": format!("语音识别连接中断：{error}")}),
                    );
                    break;
                }
                None => break,
            };
            let Message::Text(text) = message else {
                continue;
            };
            let payload: Value = match serde_json::from_str(&text) {
                Ok(payload) => payload,
                Err(_) => continue,
            };
            let code = payload["code"].as_i64().unwrap_or(0);
            if code != 0 {
                let message = payload["message"].as_str().unwrap_or("语音识别错误");
                emit_event(
                    &app,
                    &owner,
                    &event_channel,
                    json!({"type": "error", "text": message}),
                );
                break;
            }
            let slice_type = payload["result"]["slice_type"].as_i64().unwrap_or(0);
            let text = payload["result"]["voice_text_str"].as_str().unwrap_or("");
            match slice_type {
                // 1：识别中（非稳态），2：一段话识别结束（稳态）
                1 => emit_event(
                    &app,
                    &owner,
                    &event_channel,
                    json!({"type": "partial", "text": text}),
                ),
                2 => emit_event(
                    &app,
                    &owner,
                    &event_channel,
                    json!({"type": "final", "text": text}),
                ),
                _ => {}
            }
            if payload["final"].as_i64() == Some(1) {
                break;
            }
        }
        emit_event(&app, &owner, &event_channel, json!({"type": "closed"}));
        remove_session(&session_id);
    });

    Ok(json!({"started": true, "sessionId": id}))
}

/// 向会话推送一帧 PCM 音频（base64 编码的 16k 单声道 16bit 数据）。
pub async fn push(args: &[Value]) -> Result<Value> {
    let id = args
        .first()
        .and_then(Value::as_str)
        .ok_or("Missing stt session id")?;
    let payload = args
        .get(1)
        .and_then(Value::as_str)
        .ok_or("Missing stt audio payload")?;
    let Some(sink) = sessions()
        .lock()
        .unwrap()
        .get(id)
        .and_then(|s| s.sink.clone())
    else {
        return Ok(json!({"sent": false}));
    };
    let bytes = STANDARD
        .decode(payload)
        .map_err(|e| format!("Invalid stt audio payload: {e}"))?;
    let mut sink = sink.lock().await;
    sink.send(Message::Binary(bytes))
        .await
        .map_err(|e| format!("发送音频帧失败：{e}"))?;
    Ok(json!({"sent": true}))
}

/// 结束识别会话：中止事件循环并尝试发送关闭帧。
pub async fn stop(args: &[Value]) -> Result<Value> {
    let id = args
        .first()
        .and_then(Value::as_str)
        .ok_or("Missing stt session id")?;
    let Some(session) = remove_session(id) else {
        return Ok(json!({"stopped": false}));
    };
    if let Some(sink) = session.sink.as_ref() {
        let mut sink = sink.lock().await;
        let _ = sink.send(Message::Close(None)).await;
        drop(sink);
        // 先等读循环接收服务端的收尾识别结果，再中止事件循环
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
    let _ = session.cancel.send(true);
    Ok(json!({"stopped": true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> SessionConfig {
        SessionConfig {
            app_id: "1259220000".into(),
            secret_id: "AKIDsecretid".into(),
            secret_key: "secretkey".into(),
            language: "zh-CN".into(),
        }
    }

    #[test]
    fn language_maps_to_engine_model_type() {
        assert_eq!(config().engine_model_type(), "16k_zh");
        let english = SessionConfig {
            language: "en-US".into(),
            ..config()
        };
        assert_eq!(english.engine_model_type(), "16k_en");
    }

    #[test]
    fn reserve_session_rejects_duplicate_id_and_keeps_single_slot() {
        let mut table = HashMap::new();
        let (cancel, _receiver) = tokio::sync::watch::channel(false);
        reserve_session(&mut table, "session-1", cancel.clone()).unwrap();
        // 同一 id 第二次占位必须失败，且不覆盖已存在的会话
        assert!(reserve_session(&mut table, "session-1", cancel).is_err());
        assert_eq!(table.len(), 1);
    }

    #[test]
    fn signed_url_sorts_params_and_encodes_signature() {
        let url = build_signed_url(&config(), 1_673_408_372, 118_117, "c64385ee-voice");
        assert!(url.starts_with("wss://asr.cloud.tencent.com/asr/v2/1259220000?"));
        let query = url
            .strip_prefix("wss://asr.cloud.tencent.com/asr/v2/1259220000?")
            .unwrap();
        let keys = query
            .split('&')
            .map(|pair| pair.split('=').next().unwrap_or(""))
            .collect::<Vec<_>>();
        // signature 追加在按字典序排列的业务参数之后
        assert_eq!(
            keys,
            vec![
                "engine_model_type",
                "expired",
                "needvad",
                "nonce",
                "secretid",
                "timestamp",
                "voice_format",
                "voice_id",
                "signature"
            ]
        );
    }

    #[test]
    fn signature_matches_reference_algorithm() {
        // 与官方示例算法一致：sorted 原文 + HMAC-SHA1 + base64 + URL 编码。
        let url = build_signed_url(&config(), 1_673_408_372, 118_117, "c64385ee-voice");
        let query = url
            .strip_prefix("wss://asr.cloud.tencent.com/asr/v2/1259220000?")
            .unwrap();
        let signature_part = query
            .split('&')
            .find(|pair| pair.starts_with("signature="))
            .unwrap()
            .strip_prefix("signature=")
            .unwrap();
        let unsigned = query.split("&signature=").next().unwrap().to_string();
        let source = format!("asr.cloud.tencent.com/asr/v2/1259220000?{unsigned}");
        let mut mac = Hmac::<Sha1>::new_from_slice(b"secretkey").unwrap();
        mac.update(source.as_bytes());
        let expected = encode_value(&STANDARD.encode(mac.finalize().into_bytes()));
        assert_eq!(signature_part, expected);
    }

    #[test]
    fn config_requires_credentials() {
        assert!(SessionConfig::from_value(&json!({})).is_err());
        assert!(SessionConfig::from_value(&json!({
            "appId": "1", "secretId": "2", "secretKey": ""
        }))
        .is_err());
        let value = json!({"appId": "1", "secretId": "2", "secretKey": "3"});
        let parsed = SessionConfig::from_value(&value).unwrap();
        assert_eq!(parsed.language, "zh-CN");
    }
}
