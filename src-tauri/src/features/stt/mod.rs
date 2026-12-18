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

//! 实时语音识别原生支持：本地离线模型管理与腾讯云直连 WebSocket 客户端。
//!
//! 通道约定（`stt:` 前缀，低权限窗口 agent-voice-input 可调用）：
//! - `stt:model:status`     本地模型状态（未下载 / 下载中 / 已就绪 / 失败）
//! - `stt:model:download`   触发模型下载与 tar.gz 重打包（固定 URL，无任意下载面）
//! - `stt:model:archive-url` 返回本地签名 URL 供前端 WASM 加载模型
//! - `stt:tencent:start`    建立腾讯云实时语音识别 WebSocket 会话
//! - `stt:tencent:push`     推送一帧 PCM 音频（base64）
//! - `stt:tencent:stop`     结束识别会话

pub(crate) mod model;
pub(crate) mod tencent;

use crate::shared::Result;
use serde_json::Value;
use tauri::AppHandle;

pub(crate) fn handles(channel: &str) -> bool {
    channel.starts_with("stt:")
}

pub(crate) async fn handle(
    app: &AppHandle,
    owner: &str,
    channel: &str,
    args: &[Value],
) -> Result<Value> {
    match channel {
        "stt:model:status" => return Ok(model::status(app)),
        "stt:model:download" => return model::download(app, owner).await,
        "stt:model:archive-url" => return model::archive_url(app),
        "stt:tencent:start" => return tencent::start(app, owner, args).await,
        "stt:tencent:push" => return tencent::push(args).await,
        "stt:tencent:stop" => return tencent::stop(args).await,
        _ => {}
    }
    Err(format!("Unknown native stt operation: {channel}"))
}
