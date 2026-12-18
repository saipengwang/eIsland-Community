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

//! 微信 / QQ 消息通知上岛：轮询 Windows 通知中心（UserNotificationListener），
//! 过滤微信与 QQ 的新消息 Toast，并以 `im-message:received` 事件推送给灵动岛。
//! 依赖用户在系统设置中授予应用通知访问权限；未授权时静默降级并输出日志。

use super::agent::store;
use serde_json::json;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// 停止轮询的线程安全开关。
#[cfg(windows)]
static STOPPED: AtomicBool = AtomicBool::new(false);

/// Shell Hook 线程持有的 AppHandle，窗口过程触发闪动事件时用它推送上岛。
#[cfg(windows)]
static HOOK_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
/// Shell Hook 监听窗口句柄，stop() 时向其投递 WM_CLOSE 结束消息循环。
#[cfg(windows)]
static HOOK_HWND: std::sync::OnceLock<isize> = std::sync::OnceLock::new();
/// 最近一次闪动推送时间：同时用于闪动防抖与标题轮询去重。
#[cfg(windows)]
static LAST_FLASH_PUSH: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

/// 轮询间隔：系统 Toast 由应用分发，两秒内足够感知新消息。
#[cfg(windows)]
const POLL_INTERVAL: Duration = Duration::from_millis(2000);
/// WinRT 异步操作统一等待超时，避免通知服务卡死阻塞线程。
#[cfg(windows)]
const OP_TIMEOUT: Duration = Duration::from_secs(5);
/// 推送给渲染进程的事件通道。
const CHANNEL: &str = "im-message:received";
/// 微信消息上岛开关存储键名。
const WECHAT_ENABLED_KEY: &str = "wechat-notification-enabled";
/// QQ 消息上岛开关存储键名。
const QQ_ENABLED_KEY: &str = "qq-notification-enabled";

/// 判断一条系统通知归属的 IM 应用；返回与前端约定的 appId。
/// QQ 使用显示名精确匹配，避免误伤 QQ 音乐、QQ 浏览器等其他腾讯应用。
#[cfg(windows)]
fn classify(app_id: &str, display_name: &str) -> Option<&'static str> {
    let name = display_name.trim();
    let lower = name.to_lowercase();
    if lower.contains("devtools") || name.contains("开发者工具") || name.contains("输入法") {
        return None;
    }
    if name.contains("微信") || lower.contains("wechat") || app_id.to_lowercase().contains("wechat") {
        return Some("wechat");
    }
    if name.eq_ignore_ascii_case("qq") {
        return Some("qq");
    }
    None
}

/// 读取指定 IM 消息上岛开关；未配置时默认关闭，与 Agent 通知开关行为一致。
#[cfg(windows)]
fn enabled(app: &AppHandle, app_id: &str) -> bool {
    let key = if app_id == "wechat" { WECHAT_ENABLED_KEY } else { QQ_ENABLED_KEY };
    store(app, key, json!(false)) == true
}

/// 启动消息通知轮询线程。
pub fn start(app: &AppHandle) {
    #[cfg(windows)]
    {
        STOPPED.store(false, Ordering::Release);
        let _ = HOOK_APP.set(app.clone());
        // 通知中心轮询：捕获微信 / QQ 发出的系统 Toast（QQ 依赖此通道）。
        let listener_app = app.clone();
        std::thread::spawn(move || poll_loop(&listener_app));
        // Shell Hook 监听：微信 4.0 不发系统 Toast，任务栏闪动是它唯一可靠的原始信号。
        let hook_app = app.clone();
        std::thread::spawn(move || poll_wechat_hook_loop(&hook_app));
        // 微信窗口标题轮询：读取“微信(N)”提供未读条数，与闪动推送互为补充。
        let title_app = app.clone();
        std::thread::spawn(move || poll_wechat_title_loop(&title_app));
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// 停止消息通知轮询线程。
pub fn stop() {
    #[cfg(windows)]
    {
        STOPPED.store(true, Ordering::Release);
        // 向监听窗口投递 WM_CLOSE，让 Shell Hook 线程退出消息循环。
        if let Some(hwnd) = HOOK_HWND.get() {
            use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
            unsafe { PostMessageW(*hwnd as _, WM_CLOSE, 0, 0) };
        }
    }
    #[cfg(not(windows))]
    {}
}

#[cfg(windows)]
fn poll_loop(app: &AppHandle) {
    use windows::UI::Notifications::NotificationKinds;
    use windows::UI::Notifications::Management::{UserNotificationListener, UserNotificationListenerAccessStatus};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    // WinRT 调用要求线程初始化 COM；轮询线程固定使用 MTA。
    let _com_guard = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };

    let listener = match UserNotificationListener::Current() {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("[IM notify] listener unavailable: {error}");
            return;
        }
    };
    // 未授权时直接放弃：系统设置 > 通知 > 允许应用访问通知。
    match wait(listener.RequestAccessAsync()) {
        Ok(UserNotificationListenerAccessStatus::Allowed) => {}
        Ok(status) => {
            eprintln!("[IM notify] notification access denied: {status:?}");
            return;
        }
        Err(error) => {
            eprintln!("[IM notify] access request failed: {error}");
            return;
        }
    }

    // 首轮只记录存量通知 ID 作为基线，避免应用启动时旧消息全部上岛。
    let mut baseline = true;
    let mut seen: HashSet<u32> = HashSet::new();
    while !STOPPED.load(Ordering::Acquire) {
        if let Err(error) = poll_once(app, &listener, NotificationKinds::Toast, &mut seen, &mut baseline) {
            eprintln!("[IM notify] {error}");
        }
        for _ in 0..POLL_INTERVAL.as_millis() / 100 {
            if STOPPED.load(Ordering::Acquire) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

/// Shell Hook 闪动监听主循环：创建隐藏窗口接收任务栏事件，借鉴岛仔的实现方式。
/// 微信 4.0 新消息到达时任务栏按钮闪动，explorer 会向 RegisterShellHookWindow
/// 注册的窗口发送 SHELLHOOK 消息（wParam=事件类型，lParam=目标窗口句柄）。
#[cfg(windows)]
fn poll_wechat_hook_loop(_app: &AppHandle) {
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        ChangeWindowMessageFilterEx, CreateWindowExW, DefWindowProcW, DeregisterShellHookWindow,
        DestroyWindow, DispatchMessageW, GetForegroundWindow, GetMessageW,
        GetWindowThreadProcessId, PostQuitMessage, RegisterClassW, RegisterShellHookWindow,
        RegisterWindowMessageW, TranslateMessage, MSG, MSGFLT_ALLOW, WNDCLASSW, WM_DESTROY,
        WS_EX_TOOLWINDOW, WS_POPUP,
    };

    /// 隐藏监听窗口的窗口过程：处理闪动事件与 explorer 重启后的重注册。
    unsafe extern "system" fn hook_wndproc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        // SHELLHOOK 消息 ID 与 TaskbarCreated 消息 ID 由窗口数据携带。
        if message == WM_DESTROY {
            unsafe {
                DeregisterShellHookWindow(hwnd);
                PostQuitMessage(0);
            }
            return 0;
        }
        // 闪动事件：6=任务栏按钮重绘（HSHELL_REDRAW），0x8006=带 rude 标志的重绘
        // （DotIsle 实测微信在 Win11 上发送此值）。激活事件(4/0x8004)不产生提醒。
        if message == shell_hook_message_id() && is_flash_event(wparam) {
            handle_flash_event(lparam);
        }
        unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
    }

    /// SHELLHOOK 自定义消息 ID；注册失败时返回 0（窗口过程据此忽略）。
    fn shell_hook_message_id() -> u32 {
        static ID: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
        *ID.get_or_init(|| unsafe {
            use windows_sys::Win32::UI::WindowsAndMessaging::RegisterWindowMessageW;
            let name: Vec<u16> = "SHELLHOOK".encode_utf16().chain([0]).collect();
            RegisterWindowMessageW(name.as_ptr())
        })
    }

    /// 处理一次任务栏闪动：校验进程归属、前台状态与防抖后推送上岛。
    fn handle_flash_event(window: isize) {
        if window == 0 {
            return;
        }
        let Some(app) = HOOK_APP.get() else { return };
        if !is_wechat_process_by_window(window) {
            return;
        }
        // 前台去重：闪动窗口就在前台说明用户正在查看微信。
        if is_foreground(window) {
            return;
        }
        // 防抖：同一轮闪动会触发多次任务栏重绘，2 秒内只推送一次。
        if suppress_recent_flash() {
            return;
        }
        record_flash_push();
        let emit_result = app.emit(
            "eisland-ipc",
            json!({"channel":CHANNEL,"args":[{"appId":"wechat","title":"","lines":[]}]}),
        );
        if let Err(error) = emit_result {
            eprintln!("[IM notify] wechat flash emit failed: {error}");
        }
    }

    /// 判断窗口 PID 是否为微信进程。
    fn is_wechat_process_by_window(window: isize) -> bool {
        unsafe {
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(window as _, &mut pid);
            pid != 0 && is_wechat_process(pid)
        }
    }

    /// 判断指定窗口是否为当前前台窗口。
    fn is_foreground(window: isize) -> bool {
        unsafe { GetForegroundWindow() as isize == window }
    }

    /// 2 秒内已有闪动推送时返回 true（本轮重复闪动直接吞掉）。
    fn suppress_recent_flash() -> bool {
        LAST_FLASH_PUSH
            .lock()
            .ok()
            .and_then(|guard| *guard)
            .is_some_and(|at| at.elapsed() < std::time::Duration::from_secs(2))
    }

    /// 记录本次闪动推送时间。
    fn record_flash_push() {
        if let Ok(mut guard) = LAST_FLASH_PUSH.lock() {
            *guard = Some(std::time::Instant::now());
        }
    }

    // 注册窗口类并创建隐藏监听窗口。
    unsafe {
        let class_name: Vec<u16> = "EislandWechatHook".encode_utf16().chain([0]).collect();
        let wndclass = WNDCLASSW {
            lpfnWndProc: Some(hook_wndproc),
            lpszClassName: class_name.as_ptr(),
            hInstance: std::ptr::null_mut(),
            ..Default::default()
        };
        if RegisterClassW(&wndclass) == 0 {
            eprintln!("[IM notify] shell hook class registration failed");
            return;
        }
        let title: Vec<u16> = "EislandWechatHookWindow".encode_utf16().chain([0]).collect();
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            class_name.as_ptr(),
            title.as_ptr(),
            WS_POPUP,
            0,
            0,
            0,
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
        );
        if hwnd.is_null() {
            eprintln!("[IM notify] shell hook window creation failed");
            return;
        }
        let _ = HOOK_HWND.set(hwnd as isize);

        // 注册接收任务栏事件；显式放行 explorer 发来的消息（管理员运行场景必需）。
        let hook_id = shell_hook_message_id();
        let taskbar_created: Vec<u16> = "TaskbarCreated".encode_utf16().chain([0]).collect();
        let taskbar_created_id = RegisterWindowMessageW(taskbar_created.as_ptr());
        let _ = ChangeWindowMessageFilterEx(hwnd, hook_id, MSGFLT_ALLOW, std::ptr::null_mut());
        if taskbar_created_id != 0 {
            let _ = ChangeWindowMessageFilterEx(hwnd, taskbar_created_id, MSGFLT_ALLOW, std::ptr::null_mut());
        }
        if RegisterShellHookWindow(hwnd) == 0 {
            eprintln!("[IM notify] RegisterShellHookWindow failed");
            return;
        }

        // explorer 重启后 TaskbarCreated 广播到达时重新注册 Shell Hook。
        // 通过向自身窗口发送一条自定义重注册消息实现：直接在消息循环外轮询即可，简单可靠。
        let mut message = MSG {
            hwnd: std::ptr::null_mut(),
            message: 0,
            wParam: 0,
            lParam: 0,
            time: 0,
            pt: Default::default(),
        };
        loop {
            let result = GetMessageW(&mut message, std::ptr::null_mut(), 0, 0);
            if result <= 0 {
                break;
            }
            if message.message == taskbar_created_id && taskbar_created_id != 0 {
                RegisterShellHookWindow(hwnd);
            }
            TranslateMessage(&message);
            DispatchMessageW(&message);
            if STOPPED.load(Ordering::Acquire) {
                break;
            }
        }
        DeregisterShellHookWindow(hwnd);
        DestroyWindow(hwnd);
    }
}

/// 判断 SHELLHOOK 事件是否为任务栏闪动重绘；兼容 6 与 0x8006 两种形态。
fn is_flash_event(wparam: usize) -> bool {
    wparam == 6 || wparam == 0x8006
}

/// 微信窗口标题轮询主循环：检测未读数变化并推送上岛。
/// 微信 4.0 的消息提醒为应用内自绘弹窗，不经过系统通知中心，
/// 唯一可靠的未读信号是主窗口标题中的“微信(N)”。
#[cfg(windows)]
fn poll_wechat_title_loop(app: &AppHandle) {
    // prev 为 None 表示微信尚未运行或基线未建立，此时只记录不推送。
    let mut prev: Option<u32> = None;
    while !STOPPED.load(Ordering::Acquire) {
        // 微信关闭时跳过 EnumWindows 全量枚举并重建基线（M-09）。
        if !enabled(app, "wechat") {
            prev = None;
            std::thread::sleep(POLL_INTERVAL);
            continue;
        }
        let current = wechat_unread_count();
        match (prev, current) {
            // 首次发现微信窗口，仅建立基线。
            (None, Some(n)) => prev = Some(n),
            (Some(p), Some(n)) => {
                if n > p {
                    let delta = n - p;
                    // 闪动推送刚发过：本轮增量已由闪动卡片覆盖，只更新基线避免重复打扰。
                    let flash_recent = LAST_FLASH_PUSH
                        .lock()
                        .ok()
                        .and_then(|guard| *guard)
                        .is_some_and(|at| at.elapsed() < std::time::Duration::from_secs(10));
                    if !flash_recent && enabled(app, "wechat") {
                        let lines: Vec<String> = Vec::new();
                        // 标题轮询拿不到消息内容，推送未读增量让前端用 i18n 文案渲染。
                        let emit_result = app.emit(
                            "eisland-ipc",
                            json!({"channel":CHANNEL,"args":[{"appId":"wechat","title":"","lines":lines,"unreadCount":delta}]}),
                        );
                        if let Err(error) = emit_result {
                            eprintln!("[IM notify] wechat title emit failed: {error}");
                        }
                    }
                }
                // 未读清零（n < p）同样更新基线，等待下一次新增。
                prev = Some(n);
            }
            // 微信退出或窗口不可见时重置基线，重新启动后重建。
            (_, None) => prev = None,
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

/// 枚举全部顶层窗口，返回微信主窗口标题中的未读消息数；微信未运行时返回 None。
#[cfg(windows)]
fn wechat_unread_count() -> Option<u32> {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, GetWindowThreadProcessId,
    };

    // 回调与主逻辑共享的窗口收集上下文。
    struct Ctx {
        entries: Vec<(u32, String)>,
    }
    unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> i32 {
        let ctx = unsafe { &mut *(lparam as *mut Ctx) };
        let mut pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        let mut buf = [0u16; 96];
        let len = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        if len <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&buf[..len as usize]);
        ctx.entries.push((pid, title));
        1
    }

    let mut ctx = Ctx { entries: Vec::new() };
    unsafe {
        EnumWindows(Some(callback), (&mut ctx as *mut Ctx) as LPARAM);
    }

    // 先按标题过滤（便宜），再验证进程（需要打开进程句柄）。
    let mut best: Option<u32> = None;
    for (pid, title) in &ctx.entries {
        if parse_wechat_title_unread(title).is_none() {
            continue;
        }
        if !is_wechat_process(*pid) {
            continue;
        }
        if let Some(n) = parse_wechat_title_unread(title) {
            best = Some(best.map_or(n, |b: u32| b.max(n)));
        }
    }
    best
}

/// 判断窗口标题是否为微信主窗口并解析未读数：“微信” → 0，“微信(N)” → N。
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_wechat_title_unread(title: &str) -> Option<u32> {
    let t = title.trim();
    if t == "微信" || t == "WeChat" {
        return Some(0);
    }
    for prefix in ["微信(", "WeChat("] {
        if let Some(rest) = t.strip_prefix(prefix) {
            if let Some(digits) = rest.strip_suffix(')') {
                if let Ok(n) = digits.parse::<u32>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

/// 判断进程是否为微信（Weixin.exe 4.x / WeChat.exe 3.x）。
#[cfg(windows)]
fn is_wechat_process(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let handle: HANDLE = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut buf = [0u16; 512];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            buf.as_mut_ptr(),
            &mut size,
        );
        CloseHandle(handle);
        if ok == 0 {
            return false;
        }
        let path = String::from_utf16_lossy(&buf[..size as usize]).to_lowercase();
        path.ends_with("\\weixin.exe") || path.ends_with("\\wechat.exe")
    }
}

/// 拉取一次系统 Toast 通知，识别微信 / QQ 新消息并推送上岛。
#[cfg(windows)]
fn poll_once(
    app: &AppHandle,
    listener: &windows::UI::Notifications::Management::UserNotificationListener,
    kinds: windows::UI::Notifications::NotificationKinds,
    seen: &mut HashSet<u32>,
    baseline: &mut bool,
) -> Result<(), String> {
    // 微信/QQ 全部关闭时跳过 WinRT 全量通知读取：默认关闭时该开销完全浪费（M-09）。
    if !enabled(app, "wechat") && !enabled(app, "qq") {
        return Ok(());
    }
    let notifications = wait(listener.GetNotificationsAsync(kinds))?;
    for notification in notifications.into_iter() {
        let id = notification.Id().map_err(|error| error.to_string())?;
        if *baseline {
            // 基线轮只登记存量通知 ID，不推送。
            seen.insert(id);
            continue;
        }
        if seen.contains(&id) {
            continue;
        }
        // 已登记之外的全新通知才参与过滤与推送。
        let (app_id, display_name) = match notification.AppInfo() {
            Ok(info) => {
                let display = info.DisplayInfo().and_then(|d| d.DisplayName()).map(|n| n.to_string()).unwrap_or_default();
                let id = info.Id().map(|i| i.to_string()).unwrap_or_default();
                (id, display)
            }
            Err(_) => {
                seen.insert(id);
                continue;
            }
        };
        let Some(im_app) = classify(&app_id, &display_name) else {
            #[cfg(debug_assertions)]
            eprintln!("[IM notify] id={id} unmatched: name='{display_name}' app='{app_id}'");
            seen.insert(id);
            continue;
        };
        if !enabled(app, im_app) {
            seen.insert(id);
            continue;
        }
        let lines = extract_lines(&notification);
        // 使用全局广播推送，窗口级 emit 的 target 过滤会导致前端订阅收不到事件。
        let emit_result = app.emit(
            "eisland-ipc",
            json!({"channel":CHANNEL,"args":[{"appId":im_app,"title":display_name,"lines":lines}]}),
        );
        if let Err(error) = emit_result {
            eprintln!("[IM notify] emit failed: {error}");
            continue;
        }
        // 推送成功才登记，避免窗口未就绪或推送失败时丢失消息。
        seen.insert(id);
    }
    *baseline = false;
    Ok(())
}

/// 提取 Toast 通知正文文本行：优先读取 ToastGeneric 通用绑定，失败则遍历全部绑定。
#[cfg(windows)]
fn extract_lines(notification: &windows::UI::Notifications::UserNotification) -> Vec<String> {
    use windows::UI::Notifications::KnownNotificationBindings;

    let collect = |binding: &windows::UI::Notifications::NotificationBinding, lines: &mut Vec<String>| {
        if let Ok(texts) = binding.GetTextElements() {
            for text in texts.into_iter() {
                if let Ok(value) = text.Text() {
                    let value = value.to_string_lossy().trim().to_string();
                    if !value.is_empty() {
                        lines.push(value);
                    }
                }
            }
        }
    };
    let mut lines = Vec::new();
    if let Ok(body) = notification.Notification() {
        if let Ok(visual) = body.Visual() {
            if let Ok(generic) = KnownNotificationBindings::ToastGeneric() {
                if let Ok(binding) = visual.GetBinding(&generic) {
                    collect(&binding, &mut lines);
                }
            }
            if lines.is_empty() {
                if let Ok(bindings) = visual.Bindings() {
                    for binding in bindings.into_iter() {
                        collect(&binding, &mut lines);
                    }
                }
            }
        }
    }
    lines
}

/// 阻塞等待 WinRT 异步操作并带超时，复用 SMTC 的完成回调等待模式。
#[cfg(windows)]
fn wait<T: windows::core::RuntimeType>(
    task: windows::core::Result<windows_future::IAsyncOperation<T>>,
) -> Result<T, String> {
    use windows_future::{AsyncOperationCompletedHandler, AsyncStatus};
    use std::sync::mpsc;

    let task = task.map_err(|error| error.to_string())?;
    if task.Status().map_err(|error| error.to_string())? == AsyncStatus::Started {
        let (send, receive) = mpsc::sync_channel(1);
        task.SetCompleted(&AsyncOperationCompletedHandler::new(move |_, _| {
            let _ = send.try_send(());
            Ok(())
        }))
        .map_err(|error| error.to_string())?;
        if receive.recv_timeout(OP_TIMEOUT).is_err() {
            let _ = task.Cancel();
            return Err("notification operation timed out".into());
        }
    }
    task.GetResults().map_err(|error| error.to_string())
}

#[cfg(all(test, windows))]
mod tests {
    use super::{classify, is_flash_event, parse_wechat_title_unread};

    #[test]
    fn classify_识别微信与qq显示名() {
        assert_eq!(classify("", "微信"), Some("wechat"));
        assert_eq!(classify("", "WeChat"), Some("wechat"));
        assert_eq!(classify("", "微信 (测试)"), Some("wechat"));
        assert_eq!(classify("com.tencent.wechat", ""), Some("wechat"));
        assert_eq!(classify("", "QQ"), Some("qq"));
        assert_eq!(classify("", "qq"), Some("qq"));
    }

    #[test]
    fn classify_排除其他腾讯应用与开发工具() {
        assert_eq!(classify("", "QQ音乐"), None);
        assert_eq!(classify("", "QQ浏览器"), None);
        assert_eq!(classify("", "微信开发者工具"), None);
        assert_eq!(classify("", "微信输入法"), None);
        assert_eq!(classify("", "钉钉"), None);
    }

    #[test]
    fn classify_空白名称不匹配() {
        assert_eq!(classify("", "  "), None);
        assert_eq!(classify("", ""), None);
    }

    #[test]
    fn parse_wechat_title_解析未读数() {
        assert_eq!(parse_wechat_title_unread("微信"), Some(0));
        assert_eq!(parse_wechat_title_unread("微信(1)"), Some(1));
        assert_eq!(parse_wechat_title_unread("微信(12)"), Some(12));
        assert_eq!(parse_wechat_title_unread(" WeChat(3) "), Some(3));
    }

    #[test]
    fn parse_wechat_title_排除无关标题() {
        assert_eq!(parse_wechat_title_unread("微信开发者工具"), None);
        assert_eq!(parse_wechat_title_unread("微信(N)"), None);
        assert_eq!(parse_wechat_title_unread("设置"), None);
        assert_eq!(parse_wechat_title_unread(""), None);
        assert_eq!(parse_wechat_title_unread("微信(abc)"), None);
    }

    #[test]
    fn is_flash_event_兼容两种闪动形态() {
        assert!(is_flash_event(6));
        assert!(is_flash_event(0x8006));
        assert!(!is_flash_event(4));
        assert!(!is_flash_event(0x8004));
        assert!(!is_flash_event(1));
        assert!(!is_flash_event(0));
    }
}
