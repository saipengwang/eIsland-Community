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

//! 原生桌面命令入口：调用方鉴权、域服务分发与未知命令拒绝。

use super::{capture, input::source, lifecycle, services, storage, tray, window, window_settings};
use crate::{
    features::{self, windowing},
    shared::Result,
};
use serde_json::Value;
use tauri::{AppHandle, WebviewWindow};

/// 低能力窗口（启动屏、托盘菜单、特效背景）：除通用拒绝表外，还禁止写存储、
/// 截屏与持久化设置等敏感通道。这些窗口的页面功能单一，均不使用下列通道。
const LOW_PRIVILEGE_LABELS: &[&str] = &["splash", "tray-menu", "agent-voice-input", "cli-glow"];

/// 非全能力窗口（guide、capture 及低能力窗口）禁止的通道：Agent 工具执行（本机
/// 命令/计划任务/注册表）、Agent 状态与 hook 管理、任意路径下载、邮件凭据、
/// 音乐认证凭据与插件安装等代码执行/凭据面。
const RESTRICTED_PREFIXES: &[&str] = &[
    "agent:",
    "claude-code:",
    "codex:",
    "trae:",
    "dsh:",
    "qoder:",
    "download:",
    "mail:",
    "qishui:",
    "music-provider-auth:",
    "extensions:",
];

/// 低能力窗口额外禁止的精确通道：存储写入、截屏与自启动/缩放等持久化设置。
const LOW_PRIVILEGE_CHANNELS: &[&str] = &[
    "store:write",
    "store:compare-and-swap",
    "system:screenshot",
    "system:screenshot:region:start",
    "island:autostart:set",
    "island:scale:set",
];

/// 低能力窗口额外禁止的通道前缀：壁纸/图片文件读写。
const LOW_PRIVILEGE_PREFIXES: &[&str] = &["wallpaper:", "images:"];

/// 判断指定窗口是否允许调用指定通道，实现窗口能力分级（F-01）。
///
/// # 参数
/// - `label` - 窗口标签（来自 `windowing::LABELS`，前端不可伪造）
/// - `channel` - IPC 通道名
///
/// # 返回
/// - `true` - 允许调用
/// - `false` - 该窗口无权调用此通道
fn channel_allowed(label: &str, channel: &str) -> bool {
    let low = LOW_PRIVILEGE_LABELS.contains(&label);
    if label == "main" || label == "standalone" {
        return true;
    }
    if RESTRICTED_PREFIXES.iter().any(|p| channel.starts_with(p)) {
        return false;
    }
    if low
        && (LOW_PRIVILEGE_CHANNELS.contains(&channel)
            || LOW_PRIVILEGE_PREFIXES.iter().any(|p| channel.starts_with(p)))
    {
        return false;
    }
    true
}

#[tauri::command]
pub async fn desktop_ipc(
    app: AppHandle,
    window: WebviewWindow,
    channel: String,
    args: Vec<Value>,
) -> Result<Value> {
    if !windowing::LABELS.contains(&window.label()) {
        return Err("Unknown command sender".into());
    }
    if !channel_allowed(window.label(), &channel) {
        return Err(format!("Channel not allowed for window: {channel}"));
    }
    if matches!(
        channel.as_str(),
        "capture-ocr" | "capture-ocr-local" | "capture-translate"
    ) {
        source(&window, "capture")?;
    }
    if matches!(
        channel.as_str(),
        "updater:startup-auto-check-ready" | "updater:startup-auto-check-received"
    ) {
        source(&window, "main")?;
    }
    if features::agent::handles(&channel) {
        return features::agent::handle(&app, window.label(), &channel, &args).await;
    }
    if features::stt::handles(&channel) {
        return features::stt::handle(&app, window.label(), &channel, &args).await;
    }
    if channel == "runtime:schedule-wakeup" {
        return features::runtime::schedule(&app, window.label(), &args);
    }
    let value = args.first().unwrap_or(&Value::Null);
    if channel == "app:start-file-drag" {
        return features::files::start_file_drag(&window, value).await;
    }
    if matches!(
        channel.as_str(),
        "island:autostart:get" | "island:autostart:set"
    ) {
        return features::settings::autostart::handle(&app, &channel, value).await;
    }
    if let Some(result) = services::handle(&app, &channel, &args).await {
        return result;
    }
    if let Some(result) = features::settings::handle(&app, &channel, value)? {
        return Ok(result);
    }
    if let Some(result) = windowing::shortcuts::handle(&app, &channel, value)? {
        return Ok(result);
    }
    #[cfg(debug_assertions)]
    if super::debug::handles(&channel) {
        return super::debug::handle(app, window, channel, args);
    }
    if window::handles(&channel) {
        return window::handle(app, window, channel, args);
    }
    if window_settings::handles(&channel) {
        return window_settings::handle(app, window, channel, args);
    }
    if tray::handles(&channel) {
        return tray::handle(app, window, channel, args);
    }
    if capture::handles(&channel) {
        return capture::handle(app, window, channel, args).await;
    }
    if storage::handles(&channel) {
        return storage::handle(app, window, channel, args);
    }
    if lifecycle::handles(&channel) {
        return lifecycle::handle(app, window, channel, args);
    }
    Err(format!("Unknown native desktop operation: {channel}"))
}

#[cfg(test)]
mod tests {
    use super::channel_allowed;

    #[test]
    fn full_windows_allow_all_channels() {
        for label in ["main", "standalone"] {
            assert!(channel_allowed(label, "agent:local-tool:execute"));
            assert!(channel_allowed(label, "store:write"));
            assert!(channel_allowed(label, "system:screenshot"));
            assert!(channel_allowed(label, "net:fetch"));
        }
    }

    #[test]
    fn standard_windows_reject_agent_and_credentials() {
        for label in ["guide", "capture"] {
            assert!(!channel_allowed(label, "agent:local-tool:execute"));
            assert!(!channel_allowed(label, "claude-code:hook:install"));
            assert!(!channel_allowed(label, "codex:hook:set"));
            assert!(!channel_allowed(label, "trae:monitor:enable"));
            assert!(!channel_allowed(label, "dsh:status:get"));
            assert!(!channel_allowed(label, "qoder:monitor:enable"));
            assert!(!channel_allowed(label, "download:start"));
            assert!(!channel_allowed(label, "mail:inbox:list"));
            assert!(!channel_allowed(label, "qishui:decrypt"));
            assert!(!channel_allowed(label, "music-provider-auth:login"));
            assert!(!channel_allowed(label, "extensions:install"));
            // 通用能力仍然可用（guide 需写更新源设置，capture 需读配置）
            assert!(channel_allowed(label, "store:write"));
            assert!(channel_allowed(label, "store:read"));
            assert!(channel_allowed(label, "system:screenshot"));
        }
    }

    #[test]
    fn low_privilege_windows_reject_sensitive_channels() {
        for label in ["splash", "tray-menu", "agent-voice-input", "cli-glow"] {
            // 表 A：RCE / 凭据面
            assert!(!channel_allowed(label, "agent:local-tool:execute"));
            assert!(!channel_allowed(label, "download:start"));
            assert!(!channel_allowed(label, "mail:inbox:list"));
            // 表 B：存储写 / 截屏 / 持久化设置
            assert!(!channel_allowed(label, "store:write"));
            assert!(!channel_allowed(label, "store:compare-and-swap"));
            assert!(!channel_allowed(label, "system:screenshot"));
            assert!(!channel_allowed(label, "system:screenshot:region:start"));
            assert!(!channel_allowed(label, "island:autostart:set"));
            assert!(!channel_allowed(label, "island:scale:set"));
            assert!(!channel_allowed(label, "wallpaper:read-file-buffer"));
            assert!(!channel_allowed(label, "images:load"));
            // 各窗口正常功能不受影响
            assert!(channel_allowed(label, "store:read"));
            assert!(channel_allowed(label, "window:get-bounds"));
            assert!(channel_allowed(label, "tray-menu:action"));
            assert!(channel_allowed(label, "splash:video-ended"));
            assert!(channel_allowed(label, "media:play-pause"));
            // 语音输入窗口需要 STT 通道（固定模型 URL + 直连识别，无任意下载面）
            assert!(channel_allowed(label, "stt:model:status"));
            assert!(channel_allowed(label, "stt:model:download"));
            assert!(channel_allowed(label, "stt:model:archive-url"));
            assert!(channel_allowed(label, "stt:tencent:start"));
            assert!(channel_allowed(label, "stt:tencent:push"));
            assert!(channel_allowed(label, "stt:tencent:stop"));
        }
    }

    #[test]
    fn prefix_matching_is_exact() {
        // 通道前缀必须以冒号结尾，避免 "agent-extra:foo" 之类的误伤或绕过
        assert!(channel_allowed("splash", "agent-extra:foo"));
        assert!(channel_allowed("splash", "store:write-file"));
        assert!(!channel_allowed("splash", "store:write"));
    }
}
