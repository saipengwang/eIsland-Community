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

//! IMAP IDLE 推送（RFC 2177）：维持长连接即时发现新邮件，供验证码上岛秒级响应。
//! 仅支持 TLS IMAP；明文/STARTTLS 账户不启动 IDLE，由前端轮询兜底。
use super::{account, addresses, body_parts, decoded_header, fetch_part_body, Account, TIMEOUT};
use crate::shared::Result;
use imap::extensions::idle::WaitOutcome;
use imap::Session;
use native_tls::TlsStream;
use serde_json::{json, Value};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// IDLE 单次等待上限：超时后回到循环检查停止标志并自动重发 IDLE（兼顾 keepalive）。
const IDLE_WAIT: Duration = Duration::from_secs(120);

/// 断线重连退避。
const RECONNECT_BACKOFF: Duration = Duration::from_secs(5);

/// 任务代际：enable/disable 都会递增，旧任务在检查点发现代际不符即自行退出。
static GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn handles(channel: &str) -> bool {
    matches!(channel, "mail:code:idle:enable" | "mail:code:idle:disable")
}

pub async fn handle(app: &AppHandle, channel: &str, args: &[Value]) -> Result<Value> {
    if channel == "mail:code:idle:disable" {
        GENERATION.fetch_add(1, Ordering::SeqCst);
        return Ok(json!({"ok": true}));
    }
    let raw = args.first().cloned().unwrap_or(Value::Null);
    let target = account(&raw)?;
    if !target.secure {
        return Err("IDLE requires a TLS IMAP account; polling fallback remains active".into());
    }
    // 代际递增即令旧任务退出，再派新任务；重复 enable 相同账户也会重建（幂等收敛）。
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || run(app, target, generation));
    Ok(json!({"ok": true}))
}

/// 代际已过期（被新的 enable/disable 取代）时返回 true。
fn generation_retired(generation: u64) -> bool {
    GENERATION.load(Ordering::SeqCst) != generation
}

/// 任务入口：断线退避重连，直到被新一代任务取代。
fn run(app: AppHandle, acc: Account, generation: u64) {
    loop {
        if generation_retired(generation) {
            return;
        }
        if let Err(error) = idle_once(&app, &acc, generation) {
            eprintln!("[mail-idle] {error}");
            std::thread::sleep(RECONNECT_BACKOFF);
        } else {
            return;
        }
    }
}

/// 单次连接生命周期：EXAMINE INBOX → IDLE 循环 → 新邮件即时推送。
fn idle_once(app: &AppHandle, acc: &Account, generation: u64) -> Result<()> {
    let mut session = open_tls_session(acc)?;
    let outcome = (|| -> Result<()> {
        let mailbox = session.examine("INBOX").map_err(|e| e.to_string())?;
        let validity = mailbox
            .uid_validity
            .map(|v| v.to_string())
            .unwrap_or_default();
        // 基线 = 当前最大 UID：历史邮件不上岛，只推送之后的增量（与前端轮询基线语义一致）。
        let mut last_uid = session
            .uid_search("ALL")
            .map_err(|e| e.to_string())?
            .into_iter()
            .max()
            .unwrap_or(0);
        loop {
            if generation_retired(generation) {
                return Ok(());
            }
            let changed = {
                let handle = session.idle().map_err(|e| e.to_string())?;
                handle.wait_with_timeout(IDLE_WAIT).map_err(|e| e.to_string())?
                    == WaitOutcome::MailboxChanged
            };
            if !changed {
                continue;
            }
            let uids = session
                .uid_search("ALL")
                .map_err(|e| e.to_string())?
                .into_iter()
                .filter(|uid| *uid > last_uid)
                .collect::<Vec<_>>();
            for uid in uids {
                if generation_retired(generation) {
                    return Ok(());
                }
                emit_candidate(app, acc, &mut session, uid, &validity)?;
                last_uid = last_uid.max(uid);
            }
        }
    })();
    let _ = session.logout();
    outcome
}

/// 建立 TLS 会话并登录（IDLE 仅走加密直连路径）。
fn open_tls_session(acc: &Account) -> Result<Session<TlsStream<TcpStream>>> {
    let address = (acc.host.as_str(), acc.port)
        .to_socket_addrs()
        .map_err(|e| e.to_string())?
        .next()
        .ok_or_else(|| "IMAP host could not be resolved".to_owned())?;
    let socket = TcpStream::connect_timeout(&address, TIMEOUT).map_err(|e| e.to_string())?;
    socket
        .set_write_timeout(Some(TIMEOUT))
        .map_err(|e| e.to_string())?;
    let tls = native_tls::TlsConnector::builder()
        .build()
        .map_err(|e| e.to_string())?;
    let stream = tls.connect(&acc.host, socket).map_err(|e| e.to_string())?;
    let mut client = imap::Client::new(stream);
    client.read_greeting().map_err(|e| e.to_string())?;
    client
        .login(&acc.user, &acc.secret)
        .map_err(|(error, _)| error.to_string())
}

/// 拉取单封新邮件的主题与正文并广播给前端（提取验证码逻辑在前端）。
fn emit_candidate(
    app: &AppHandle,
    acc: &Account,
    session: &mut Session<TlsStream<TcpStream>>,
    uid: u32,
    validity: &str,
) -> Result<()> {
    let uid_str = uid.to_string();
    let messages = session
        .uid_fetch(&uid_str, "(UID ENVELOPE BODYSTRUCTURE)")
        .map_err(|e| e.to_string())?;
    let Some(message) = messages.iter().next() else {
        return Ok(());
    };
    let envelope = message.envelope();
    let subject = decoded_header(envelope.and_then(|v| v.subject));
    let from = envelope.map(|v| addresses(&v.from)).unwrap_or_default();
    let parts = message
        .bodystructure()
        .map(|node| body_parts(node, vec![]))
        .unwrap_or_default();
    // 与阅读器一致：HTML 优先，其次纯文本。
    let Some(part) = parts
        .iter()
        .find(|part| part.mime == "text/html")
        .or_else(|| parts.iter().find(|part| part.mime == "text/plain"))
        .cloned()
    else {
        return Ok(());
    };
    let (body, _) = fetch_part_body(session, &uid_str, &part)?;
    // 必须用全局广播：窗口级 emit 带 target 过滤，前端全局 listen 收不到。
    let _ = app.emit(
        "eisland-ipc",
        json!({"channel":"mail:code-candidate","args":[{
            "emailAddress": acc.user,
            "uid": uid_str,
            "uidValidity": validity,
            "subject": subject,
            "from": from,
            "body": body
        }]}),
    );
    Ok(())
}
