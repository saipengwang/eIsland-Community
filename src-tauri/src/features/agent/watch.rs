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

//! 通用文件事件驱动监控引擎：递归监听若干目录，事件防抖后触发一次重扫。
//!
//! 设计口径与 qoder::watch 一致（防抖 / 上限 / 活跃看门狗 / 空闲兜底 / 目录缺失重试），
//! 供 trae、dsh、codex 三个模块复用，替代原先的固定 5 秒周期轮询。

use notify::{
    event::{AccessKind, EventKind},
    Event, RecommendedWatcher, RecursiveMode, Watcher,
};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};

const WATCH_DEBOUNCE_MS: u64 = 200;
const WATCH_MAX_WAIT_MS: u64 = 600;
const ACTIVE_WATCHDOG_MS: u64 = 1_000;
const FALLBACK_SCAN_MS: u64 = 15_000;
const RECENT_ACTIVE_MS: u64 = 60_000;
const RETRY_WATCH_MS: u64 = 5_000;

enum Signal {
    Changed(Vec<PathBuf>),
    Stop,
}

/// watcher 句柄：停止位 + 唤醒信号 + 线程句柄，stop() 时同步回收线程与系统通知句柄。
pub(super) struct WatchHandle {
    stopped: Arc<AtomicBool>,
    signal: Option<mpsc::Sender<Signal>>,
    thread: Option<JoinHandle<()>>,
}

impl WatchHandle {
    /// 停止监控线程并等待其退出，避免线程与监听句柄泄漏。
    pub(super) fn stop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        if let Some(sender) = self.signal.take() {
            let _ = sender.send(Signal::Stop);
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for WatchHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// 启动事件驱动监控线程。
///
/// `targets` 返回需要监听的目录；目录缺失时退到最近存在的父目录（非递归）并按
/// `RETRY_WATCH_MS` 重试，目录出现后自动升级为递归监听。
/// `on_change` 在防抖结束或兜底周期到点时调用，参数为本次触发涉及的事件路径
/// （兜底/看门狗触发时为空切片），调用方据此决定是否失效缓存再扫描。
pub(super) fn spawn<T, S>(targets: T, on_change: S) -> WatchHandle
where
    T: Fn() -> Vec<PathBuf> + Send + 'static,
    S: Fn(&[PathBuf]) + Send + 'static,
{
    let stopped = Arc::new(AtomicBool::new(false));
    let flag = stopped.clone();
    let (sender, receiver) = mpsc::channel::<Signal>();
    let thread_sender = sender.clone();
    let thread = std::thread::spawn(move || {
        let mut watchers: Vec<RecommendedWatcher> = Vec::new();
        let mut watched: Vec<(PathBuf, RecursiveMode)> = Vec::new();
        let mut pending: Vec<PathBuf> = Vec::new();
        let mut last_change: Option<Instant> = None;
        // 每轮循环：重建监听（必要时）→ 扫描一次 → 等待事件或兜底超时
        while !flag.load(Ordering::Acquire) {
            let desired = targets();
            let all_ready = !desired.is_empty() && desired.iter().all(|path| path.is_dir());
            let resolved = resolve_targets(&desired);
            if resolved != watched {
                watchers = build_watchers(&resolved, thread_sender.clone());
                watched = resolved;
            }
            let paths = std::mem::take(&mut pending);
            on_change(&paths);
            // 目录尚未就绪时按重试节奏重建；活跃期（最近有事件）走看门狗，否则走空闲兜底
            let idle_wait = if !all_ready || watchers.is_empty() {
                RETRY_WATCH_MS
            } else if last_change
                .is_some_and(|at| at.elapsed() < Duration::from_millis(RECENT_ACTIVE_MS))
            {
                ACTIVE_WATCHDOG_MS
            } else {
                FALLBACK_SCAN_MS
            };
            match receiver.recv_timeout(Duration::from_millis(idle_wait)) {
                Ok(Signal::Changed(paths)) => {
                    pending.extend(paths);
                    last_change = Some(Instant::now());
                    let started = Instant::now();
                    let mut last = started;
                    // 防抖：静默满 WATCH_DEBOUNCE_MS 或累计满 WATCH_MAX_WAIT_MS 即重扫
                    loop {
                        if flag.load(Ordering::Acquire) {
                            break;
                        }
                        let elapsed = started.elapsed().as_millis() as u64;
                        let quiet = last.elapsed().as_millis() as u64;
                        if quiet >= WATCH_DEBOUNCE_MS || elapsed >= WATCH_MAX_WAIT_MS {
                            break;
                        }
                        let remain = (WATCH_DEBOUNCE_MS - quiet)
                            .min(WATCH_MAX_WAIT_MS - elapsed)
                            .max(1);
                        match receiver.recv_timeout(Duration::from_millis(remain)) {
                            Ok(Signal::Changed(paths)) => {
                                pending.extend(paths);
                                last = Instant::now();
                            }
                            Ok(Signal::Stop) => break,
                            Err(_) => break,
                        }
                    }
                }
                Ok(Signal::Stop) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });
    WatchHandle {
        stopped,
        signal: Some(sender),
        thread: Some(thread),
    }
}

/// 目录存在则递归监听；缺失则退到最近存在的父目录，只监听其直接子项的创建。
fn resolve(path: &Path) -> Option<(PathBuf, RecursiveMode)> {
    if path.is_dir() {
        return Some((path.to_path_buf(), RecursiveMode::Recursive));
    }
    path.ancestors()
        .skip(1)
        .find(|dir| dir.is_dir())
        .map(|dir| (dir.to_path_buf(), RecursiveMode::NonRecursive))
}

fn resolve_targets(targets: &[PathBuf]) -> Vec<(PathBuf, RecursiveMode)> {
    let mut resolved: Vec<(PathBuf, RecursiveMode)> = Vec::new();
    for path in targets {
        let Some(target) = resolve(path) else {
            continue;
        };
        if !resolved.iter().any(|(known, _)| known == &target.0) {
            resolved.push(target);
        }
    }
    resolved
}

fn build_watchers(
    targets: &[(PathBuf, RecursiveMode)],
    sender: mpsc::Sender<Signal>,
) -> Vec<RecommendedWatcher> {
    let mut watchers = Vec::new();
    for (path, mode) in targets {
        let tx = sender.clone();
        let Ok(mut watcher) = notify::recommended_watcher(move |event: notify::Result<Event>| {
            match event {
                Ok(event) => {
                    // 读取类事件不代表数据写入，直接忽略以免高频空扫
                    if matches!(
                        event.kind,
                        EventKind::Access(AccessKind::Read | AccessKind::Open(_))
                    ) {
                        return;
                    }
                    let _ = tx.send(Signal::Changed(event.paths));
                }
                // 监听出错（含句柄失效）一律当作「可能变了」，交给扫描端兜底
                Err(_) => {
                    let _ = tx.send(Signal::Changed(Vec::new()));
                }
            }
        }) else {
            continue;
        };
        if watcher.watch(path, *mode).is_ok() {
            watchers.push(watcher);
        }
    }
    watchers
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, sync::atomic::AtomicUsize};

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("eisland-watch-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_directory_falls_back_to_existing_parent() {
        let dir = temp_dir("fallback");
        let missing = dir.join("sessions").join("nested");
        let (path, mode) = resolve(&missing).unwrap();
        assert_eq!(path, dir);
        assert!(matches!(mode, RecursiveMode::NonRecursive));
        let (path, mode) = resolve(&dir).unwrap();
        assert_eq!(path, dir);
        assert!(matches!(mode, RecursiveMode::Recursive));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_events_trigger_rescan_and_handle_stops_thread() {
        let dir = temp_dir("events");
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();
        let target = dir.clone();
        let mut handle = spawn(
            move || vec![target.clone()],
            move |_| {
                counter.fetch_add(1, Ordering::AcqRel);
            },
        );
        // 首次扫描完成即代表监听句柄已建立
        let deadline = Instant::now() + Duration::from_secs(10);
        while hits.load(Ordering::Acquire) < 1 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(hits.load(Ordering::Acquire), 1);
        fs::write(dir.join("probe.jsonl"), b"{}\n").unwrap();
        while hits.load(Ordering::Acquire) < 2 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            hits.load(Ordering::Acquire) >= 2,
            "文件写入事件应触发重扫"
        );
        handle.stop();
        assert!(handle.thread.is_none(), "stop 后线程句柄应被回收");
        assert!(handle.stopped.load(Ordering::Acquire));
        let after_stop = hits.load(Ordering::Acquire);
        fs::write(dir.join("probe2.jsonl"), b"{}\n").unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(hits.load(Ordering::Acquire), after_stop, "停止后不应再扫描");
        let _ = fs::remove_dir_all(&dir);
    }
}
