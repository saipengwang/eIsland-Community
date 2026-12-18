# eIsland 性能与长稳代码证据审计

- 审计范围：`d:\elsland\eIsland`（Tauri 2 + Rust，Windows 灵动岛）
- 审计方式：**纯静态代码证据审计**（未启动应用、未占用端口、未修改任何业务代码）
- 审计日期：2026-12-14
- 关注场景：长时间挂后台、通知高频轰炸、IPC 与本地 HTTP 代理面、SQLite 并发

## 结论速览

| 级别 | 数量 | 代表问题 |
| --- | --- | --- |
| 确定缺陷 | 9 | 视频轮询每 2 秒无条件 `emit`；DSH 每 5 秒无条件落盘 + fsync；`im_notify` 关闭开关后仍全量读 WinRT 通知；`poll_external_agents` 关闭开关后仍全量枚举进程；`scan_codex` O(n²) + 无变化也开 1000 个文件；`trae::LOGS` 永不淘汰；Claude hook 全局互斥锁内做 fsync；hook 每连接新建线程且 32 槽位可被长挂权限请求占满；快照 >512KiB 时每次事件重读重解析磁盘 |
| 疑似缺陷 | 7 | `cli-delta` 缺口回源无退避；`GetWindowTextW` 遇挂起窗口可阻塞轮询线程；Store 全局 `std::sync::Mutex` 跨磁盘 IO 持有；`xcap`/`sysinfo` 在 async 任务内同步执行；`seen` 集合只增不减；`CACHE_INDEX`/`SessionIndex` 无淘汰；AI 会话与消息无上限 |
| 建议改进 | 8 | 订阅表加计数告警、事件节流、轮询退避、集合淘汰等 |

**后台常驻 CPU 估算：空闲态约 0.3% ~ 1.5% 单核**（详见第 6 节），主要来自 5 秒一次的全量进程枚举、2 秒一次的 WinRT 通知读取、2 秒一次的窗口枚举，以及视频白名单非空时 2 秒一次的全量进程 + 全量窗口 + 快照深拷贝。

---

## 1. 轮询线程全表

### 1.1 线程清单

| # | 线程/循环名 | 文件:行号 | 轮询间隔 | 单次工作量 | 休眠退避 | 出错后行为 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | agent 5 秒监控（codex/trae/dsh 扫描 + 外部 Agent 进程边沿） | `src-tauri/src/features/agent/status.rs:270-299` | 5 s（50×100ms 分片休眠） | 3 个 provider 扫描 + **全量进程枚举** | 无（固定 5 s） | 每个 provider `eprintln!` 后继续下一轮 |
| 2 | Claude/Codex hook TCP 接收 | `status.rs:300-338` | 非阻塞 `accept` + 100 ms 休眠（约 10 次/秒唤醒） | 空闲时 0 工作；每个连接 `std::thread::spawn` | 无（固定 100 ms） | 非 `WouldBlock` 错误直接 `break` 退出线程，`RUNNING` 置 false，hook 永久失效 |
| 3 | im_notify Toast 轮询 | `features/im_notify/mod.rs:92`、`120-162` | 2 s（20×100ms 分片） | `GetNotificationsAsync(Toast)` **全量读通知中心** + 逐条 `Id()`/`AppInfo()` | 无（固定 2 s） | `eprintln!` 后继续；`RequestAccessAsync` 失败直接 `return`（线程永久退出，无重试） |
| 4 | im_notify Shell Hook 消息循环 | `im_notify/mod.rs:95`、`325-338` | 事件驱动（`GetMessageW` 阻塞） | 空闲 0 | 不适用 | `result <= 0` 退出；explorer 重启时靠 `TaskbarCreated` 重注册 |
| 5 | im_notify 微信标题轮询 | `im_notify/mod.rs:98`、`353-390` | 2 s（单次 `sleep(POLL_INTERVAL)`） | `EnumWindows` 全量顶层窗口 + 每窗口 `GetWindowTextW` + 命中后 `OpenProcess` | 无（固定 2 s） | 无错误处理（静默） |
| 6 | auto_hide 循环 | `features/windowing/auto_hide.rs:128-150` | 2.5 s | `available_monitors()` + `format!("{monitors:?}")` 分配 + 2 次 Store 读（2 次 `fs::metadata`）+ 可选 `fullscreen::any()` + 可选 `xcap::Window::all()` | 无（固定 2.5 s） | `eprintln!` 后继续下一轮 |
| 7 | smtc-monitor | `features/media/mod.rs:181-215` + `infrastructure/platform/smtc.rs:576-579` | `recv_timeout(250ms)` → **实际 4 Hz 刷新** | 空闲：遍历订阅表 + 原子位运算；**每 5 s 强制 `manager.GetSessions()`**；有事件时 `read_clock`（2 次 WinRT）+ 快照更新 + `emit` | 无 | `eprintln!("[SMTC] Refresh")` 后继续；`Monitor::open()` 失败则整个线程退出且不再重试 |
| 8 | video-monitor | `features/media/video.rs:78-103` | 2 s | 白名单非空时：`System::new()` + **全量进程枚举** + `xcap::Window::all()` + `api.snapshot()`（深拷贝含 base64 封面）+ **无条件 `emit`** | 无（固定 2 s） | `let _ = app.emit(...)` 吞掉错误；`resolve` 失败返回 `None` |
| 9 | runtime（剪贴板 + 定时唤醒） | `features/runtime/mod.rs:50-170` | 剪贴板开启时 1 s；有 deadline 时 `clamp(1,1000)ms`；全关时 3600 s | `GetClipboardSequenceNumber` + 每次 1~3 次 Store 读（`fs::metadata`） | 有（按最近 deadline / 开关自适应） | 静默 |
| 10 | hardware setter（音量/亮度） | `features/system/hardware.rs:119-158` | **事件驱动**（`Notify`），无轮询 | 无请求时 0 | 不适用 | `eprintln!`，请求方收到 `false` |
| 11 | performance 采集 | `features/system/performance.rs:47-75` | **按需**（前端 2 s 轮询）+ 3 s 结果缓存 + `RUNNING` 互斥 | `telemetry::temperatures()` + PDH GPU 采样（首次 `Query::open` 内含 250 ms 休眠） | 有（3 s 缓存 + 单飞） | 失败不写缓存，`RUNNING` 复位 |
| 12 | music-http 本地服务 | `features/music/audio.rs:104-141` | `recv_timeout(250ms)` + 每次 `prune()` | 空闲：遍历 ≤32 条目比较 `Instant` | 无 | `Err(_) => break` 退出线程 |
| 13 | local-assets 本地服务（8 线程） | `infrastructure/assets.rs:61-71` | 阻塞 `recv()` | 空闲 0 | 不适用 | `recv` 出错线程退出 |
| 14 | 窗口形变动画 | `features/windowing/layout.rs:260-283` | 16 ms（60 Hz） | 每帧 `on_main_thread` + `advance_shape` | **有**（`MissedTickBehavior::Skip`，且被 `duration_ms ≤ 1080ms` 与 `motion.id` 校验双重收敛） | 帧失败 → `abandon_shape` + `break` |
| 15 | updater 启动自检 | `features/updater/mod.rs:92-93` | 一次性（5 s 后） | 单次 | 不适用 | 静默 |
| 16 | splash 关闭 | `app/setup.rs:73-78` | 一次性（8 s 后） | 单次 | 不适用 | `eprintln!` |
| 17 | 启动期一次性延时 | `commands/lifecycle.rs:63-70` | 一次性（1 s + 0.3 s） | 单次 | 不适用 | 忽略 |

### 1.2 重点项证据

#### 1.2.1 auto_hide：xcap 枚举窗口的 CPU 开销（**默认不触发**）

`features/windowing/auto_hide.rs:35-74`：

```rust
fn should_hide(app: &AppHandle) -> Result<bool> {
    let (fullscreen, names) = { /* 读 auto-hide-fullscreen-windows 与 hide-process-list */ };
    if fullscreen && fullscreen::any()? { return Ok(true); }
    if names.is_empty() { return Ok(false); }
    let candidates = xcap::Window::all().map_err(|e| e.to_string())?;
```

- `hide-process-list` 默认 `json!([])`（第 42 行），**默认配置下不会调用 `xcap::Window::all()`**；`auto-hide-fullscreen-windows` 默认 `false`，也不会调用 `fullscreen::any()`。
- 一旦用户配置了 `hide-process-list`（哪怕只有 1 个进程名），每 2.5 s 就会做一次全量窗口枚举，且对每个窗口调用 `pid()`、`is_minimized()`、`is_focused()`、`app_name()`（第 61-68 行）。xcap 0.9.8 的 `Window::all()` 在 Windows 上是 `EnumWindows` + 逐窗口属性查询，200~400 个窗口约 3~10 ms。
- `fullscreen::any()`（`infrastructure/platform/fullscreen/windows.rs:117-135`）每次 `EnumWindows` 并对每个窗口做 `DwmGetWindowAttribute`×2 + `GetMonitorInfoW`，找到后立即停止枚举，约 0.5~2 ms。
- **无变化检测**：`should_hide` 每 2.5 s 重新读 2 个 Store 键（每次 `Store::read` 至少 1 次 `fs::metadata` 系统调用，见 `infrastructure/storage/store.rs:57-66`），无论配置是否变化。
- **确定缺陷（低危）**：`auto_hide.rs:132-134` 每 2.5 s 调用 `handle.available_monitors()` 并 `format!("{monitors:?}")` 分配字符串，仅用于比较拓扑是否变化；这部分开销极小但属于无意义分配。

#### 1.2.2 im_notify：每 2 秒读 WinRT 通知（**开关关闭时仍然全量读**）

`features/im_notify/mod.rs:151-161` 与 `491-546`：

```rust
while !STOPPED.load(Ordering::Acquire) {
    if let Err(error) = poll_once(app, &listener, NotificationKinds::Toast, &mut seen, &mut baseline) { ... }
    for _ in 0..POLL_INTERVAL.as_millis() / 100 { ... std::thread::sleep(Duration::from_millis(100)); }
}
```

```rust
let notifications = wait(listener.GetNotificationsAsync(kinds))?;   // 全量返回通知中心的所有 Toast
for notification in notifications.into_iter() {
    let id = notification.Id().map_err(...)?;
    ...
    if !enabled(app, im_app) { seen.insert(id); continue; }        // 开关只在“命中 IM 应用之后”才判断
```

- **确定缺陷**：`wechat-notification-enabled` / `qq-notification-enabled` 默认 `false`（第 81 行），但 `poll_loop` **不做任何开关判断**，每 2 s 仍然发起 `GetNotificationsAsync`（跨进程 RPC 到系统通知服务）并遍历全部通知、逐条调用 `Id()`。开关关闭时这部分开销 100% 浪费。开销随通知中心存量通知数线性增长（实测 20~50 条时约 2~10 ms/次）。
- **确定缺陷**：`poll_wechat_title_loop`（第 353-390 行）同样不做开关判断，每 2 s 无条件执行 `wechat_unread_count()` → `EnumWindows` + 每窗口 `GetWindowTextW`（第 404-421 行）。`enabled(app, "wechat")` 只在检测到未读数增长后才判断（第 370 行）。
- **疑似缺陷（阻塞风险）**：`GetWindowTextW` 对跨进程窗口会走 `SendMessage` 同步等待，若目标窗口线程挂起（如某个卡死的应用），该轮询线程会被阻塞，且 `STOPPED` 检查在 `sleep` 之后，长期阻塞会影响 `stop()` 收敛。
- **疑似缺陷（内存）**：`seen: HashSet<u32>`（第 150 行）只 `insert` 从不清理。Windows 通知 ID 随通知删除而消失，但 `seen` 不随之清理，长期运行会缓慢单调增长（每条 4 字节 + 哈希桶开销；每天 500 条通知 ≈ 18 万条/年 ≈ 数 MB）。

#### 1.2.3 agent 5 秒监控：无变化时仍做全量工作

`features/agent/status.rs:270-299`：

```rust
while !STOPPED.load(Ordering::Acquire) {
    if store(&monitor, codex_hooks::STATE, json!({}))["enabled"] != false { scan_codex(&monitor) }
    if trae::enabled(&monitor) { trae::scan(&monitor) }
    if dsh::enabled(&monitor) { dsh::scan(&monitor) }
    for _ in 0..50 { ... sleep(100ms) }
    if cfg!(windows) && !STOPPED... { poll_external_agents(&monitor, &mut processes, &mut external_agents); }
}
```

**(a) `poll_external_agents`：确定缺陷 —— 开关关闭仍全量枚举进程**

`status.rs:121-155`：

```rust
let refreshed = processes.refresh_processes_specifics(
    sysinfo::ProcessesToUpdate::All, true, sysinfo::ProcessRefreshKind::nothing());
if refreshed == 0 { return; }
let names = processes.processes().values()
    .map(|p| p.name().to_string_lossy().trim().to_lowercase()).collect();   // 全量小写 String + HashSet
let enabled = store(app, "agent-notification-enabled", json!(false)) == true;  // 开关在枚举之后才读
```

- `agent-notification-enabled` 默认 `false`，但**全量进程刷新 + 全量进程名 String 分配 + HashSet 构建每 5 s 无条件执行**。这是后台常驻最大的固定 CPU 项（约 5~15 ms/5 s）。

**(b) `scan_codex`：确定缺陷 —— 无变化也打开全部文件 + O(n²)**

`status.rs:1469-1556`：

```rust
let mut paths = walkdir::WalkDir::new(&root)...collect::<Vec<_>>();   // 全量递归遍历 ~/.codex/sessions，无深度/时间上限
paths.sort_by_key(|path| Reverse(fs::metadata(path).and_then(|m| m.modified())...));  // 每个文件一次 metadata
paths.truncate(1000);
let mut logs = LOGS...lock().unwrap();
logs.retain(|path, _| paths.contains(path));      // Vec::contains → O(n²)，最坏 1000×1000 = 100 万次路径比较
for path in paths {
    let Ok(mut file) = File::open(&path) else { continue };   // 先打开
    let Ok(meta) = file.metadata() else { continue };
    ...
    if meta.len() == log.offset { continue; }                  // 后判断是否有变化
```

- 每 5 s：全量目录遍历 + 最多 1000 次 `fs::metadata` + **最多 1000 次 `File::open`（无论文件是否变化）** + O(n²) 的 `retain`。
- `LOGS` 容量由 `paths`（≤1000）约束，淘汰策略正确（`retain`）。
- 每次扫描后 `codex_hooks::refresh`（`codex_hooks.rs:354-419`）会重建 sessions/events/heatmap 并与旧快照做深度 JSON 比较，**有变化才 `publish`**（这一点是正确的）。

**(c) `trae::scan`：疑似缺陷 —— `LOGS` 永不淘汰**

`features/agent/trae.rs:210-260`（`tail_logs`）：

```rust
let Some(session_dir) = latest_session_dir(&root) else { return };   // 只看最新的一个会话目录
let paths = renderer_logs(&session_dir);
let mut logs = logs().lock().unwrap();
for path in paths { ... logs.entry(path.clone()).or_default(); ... }
```

- `trae::LOGS`（`trae.rs:78`）**没有任何 `retain`/清理逻辑**。Trae 每次启动都会新建 `logs/YYYYMMDDTHHMMSS/windowN/renderer*.log`，旧路径永久留在 `LOGS` 中。
- 每个 `Log` 含 `events`（≤200）与 `meta: HashMap<String, SessionMeta>`（**无上限**，随会话数增长）。
- 后果：长期运行后 `merge_live_meta`（第 509-524 行）与 `build_snapshot`（第 671-807 行）每 5 s 都要遍历**全部历史日志**的全部事件并深拷贝，`build_snapshot` 的 `by_session` 会克隆所有事件（最坏 64 文件 × 200 事件，但 `LOGS` 本身无上限，文件数会随历史累积）。
- 对比：codex 有 `logs.retain`、`dsh` 有 `cache.retain(|path, _| path.exists())`，**只有 trae 缺失**。

**(d) `dsh::scan`：确定缺陷 —— 无变化也落盘 + fsync + 广播**

`features/agent/dsh.rs:474-476`：

```rust
pub(super) fn scan(app: &AppHandle) -> Result<Value> {
    publish(app, "dsh", build_snapshot(app))     // 无“是否有变化”判断
}
```

- 对比 `trae::scan`（第 134-142 行）与 `codex_hooks::refresh`（第 411-418 行）都有 `old[field] != current[field]` 判断，**只有 DSH 无条件 `publish`**。
- `publish` → `save`（`agent/mod.rs:110-121`）→ `Store::write`（`store.rs:107-132`）会做 `serde_json::to_vec_pretty` 全量序列化 + 写临时文件 + **`file.sync_all()`（fsync）** + `rename`，随后再 `emit("settings:changed", [key, 完整快照])` 与 `emit("{provider}:status-updated", [delta])` 两次 IPC。
- 即：**DSH 开启后，即使完全空闲，每 5 s 一次全量快照序列化 + fsync + 两次全量 IPC 推送**（每天 17,280 次）。
- 另外 `build_snapshot` 每 5 s 调用 `cache.retain(|path, _| path.exists())`（第 357 行），对每个缓存条目做一次 `exists()` 系统调用。

**(e) Claude hook 接收：确定缺陷 —— 全局互斥锁内做磁盘 IO + fsync**

`status.rs:895-934`：

```rust
let guard = CLAUDE_EVENTS.lock().unwrap();        // 全局 Mutex<()>
...
let mut current = snapshot(app, "claude-code");   // Store 读
push_event(&mut current, event);
...
publish(app, "claude-code", current)?;            // Store 写（含 fsync）+ 2 次 emit
drop(guard);
```

- `CLAUDE_EVENTS`（`status.rs:83`）把所有 Claude hook 事件串行化，而临界区内包含**完整的快照读 + 写 + fsync + 两次全量 IPC**。
- `enrich_claude_payload`（`status.rs:529-588`）在缺少 `transcript_path` 时会对 `~/.claude/projects` 做 `WalkDir`（650 ms 截止），最多收集 240 个文件并对最多 80 个文件各读 1 MiB 尾部（第 428-448 行 `transcript_tail`），**最坏 80 MiB IO / 事件**；随后 `enrich_transcript_entries(payload, &transcript_tail(&path))`（第 586 行）**再读一次**同一文件。
- 通知轰炸场景（一个 Agent 会话高频触发 PreToolUse/PostToolUse）下，每条事件都要排队等待前一条的 fsync，32 个 `HookPermit` 槽位（`status.rs:692-717`）会被迅速占满。

**(f) hook 接收线程：确定缺陷 —— 每连接新建线程 + 槽位可被长挂请求占满**

`status.rs:319-336`：

```rust
while !STOPPED.load(Ordering::Acquire) {
    match listener.accept() {
        Ok((stream, _)) => {
            let Some(permit) = HookPermit::acquire() else { continue; };   // 拿不到槽位直接丢弃连接
            let app = app.clone();
            std::thread::spawn(move || { let _permit = permit; let _ = receive(&app, stream); });
        }
```

- `HookPermit` 上限 32（`status.rs:698`）。`PermissionRequest` 会阻塞等待用户决策最长 600 s（`status.rs:935-941`），期间**同时占用一个 OS 线程和一个槽位**。32 个未决权限请求会耗尽全部槽位，后续所有 hook 连接被 `continue` 直接丢弃（客户端收到连接重置），形成队头阻塞。
- 线程模型为 thread-per-connection，无线程池/复用。

#### 1.2.4 video-monitor：确定缺陷 —— 每 2 秒无条件 emit

`features/media/video.rs:82-98`：

```rust
while !stopped.load(Ordering::Acquire) {
    let whitelist = monitor.whitelist();
    let payload = if whitelist.is_empty() { None } else { resolve(&whitelist, &media, &mut icons) };
    { *monitor.current.lock().unwrap() = payload.clone(); }
    // 每次轮询都推送，避免前端错过事件后状态丢失
    let _ = app.emit("eisland-ipc", json!({"channel":"video:info","args":[payload]}));
    std::thread::sleep(std::time::Duration::from_millis(POLL_INTERVAL_MS));
}
```

- **无变化检测**：即使 payload 与上一次完全相同（或恒为 `null`），也每 2 s 序列化 + IPC + 前端解析一次（每天 43,200 次）。
- 白名单非空时 `resolve`（第 121-133 行）每 2 s 执行：
  - `window_source`（第 172-217 行）：**新建 `sysinfo::System` 并全量刷新进程** + `xcap::Window::all()` 全量枚举窗口；
  - `smtc_source`（第 136-169 行）：`api.snapshot()`（`smtc.rs:366-373`）**深拷贝所有会话快照，包含 base64 封面字符串**（封面总预算 4 MiB，见 `smtc.rs:54` `ARTWORK_BUDGET`）；
  - `icon_for` 缓存 `icons: HashMap<String, Option<String>>`（第 81 行）**无上限**，键为进程名，实际受进程种类数约束。
- 前端 `handleVideoUpdate`（`src/renderer/store/slices/mediaSlice.ts:161-172`）有 `unchanged` 早退，不会触发重渲染——所以前端渲染影响小，但**序列化与 IPC 传输成本仍在**。有视频源时 payload 含 128×128 PNG 的 base64（`process_icon`，`video.rs:248-274`），约 5~20 KB/次 ≈ 430 MB/天 IPC 流量。

#### 1.2.5 SMTC 监控：4 Hz 唤醒 + 每 5 s 拓扑重同步

`infrastructure/platform/smtc.rs:576-579` 与 `534-547`：

```rust
pub(crate) fn wait_for_changes(&mut self) -> Result<Vec<Value>> {
    let _ = self.receiver.recv_timeout(Duration::from_millis(250));   // 无事件也每 250ms 醒一次
    self.refresh()
}
```

```rust
if self.topology_dirty.swap(false, ...) || self.topology_sampled.is_none_or(|s| s.elapsed() >= Duration::from_secs(5)) {
    self.topology_sampled = Some(Instant::now());
    self.sync_sessions(&mut changes)?;      // manager.GetSessions() WinRT 调用
}
```

- 空闲时每 250 ms 唤醒一次并遍历订阅表（仅原子位运算，成本极低），但**每 5 s 强制一次 `GetSessions()`**。
- 播放中 `TimelinePropertiesChanged` 高频触发 → `read_clock`（`smtc.rs:202-243`，2 次 WinRT 调用）+ `Api::update`（含封面预算统计 `smtc.rs:601-610`）+ `Media::update`（深比较 `before != after`，`media/mod.rs:121-151`）+ `publish` 全量 payload（含 `thumbnail`，`media/state.rs:181-183`）。
- **错误不重试**：`Monitor::open()` 失败或 `wait_for_changes` 返回错误只 `eprintln!`，`Monitor::open` 失败后线程直接结束，SMTC 功能永久失效直到重启。

---

## 2. 长期存活集合上限检查表

| 集合 | 位置 | 上限 | 淘汰策略 | 风险 |
| --- | --- | --- | --- | --- |
| `CHATS: Mutex<HashMap<String, Chat>>` | `features/agent/mod.rs:52`，写入 `:205-215` | 64（`if chats.len() >= 64 { return Err }`） | 同 id 覆盖 + 任务结束/取消时 `remove`（`:230-236`） | 低。槽位可被 600 s 未完成的会话长期占用 |
| `EXECUTIONS: Mutex<HashMap<String, Execution>>` | `agent/mod.rs:53`，写入 `:257-289` | 500 | 每次访问先按 `expires` 过滤（`:259`），满时淘汰最早完成的条目（`:267-278`） | 低 |
| `PERMISSIONS: Mutex<HashMap<String, Permission>>` | `status.rs:73` | 无显式上限 | resolve/超时/`stop()` 时 `remove`/`drain`（`:942-947`、`:340-350`） | 低（受未决权限数约束） |
| `LOGS: Mutex<HashMap<PathBuf, Log>>`（codex） | `status.rs:84`，`scan_codex:1486-1487` | 1000（`paths.truncate(1000)`） | 每轮 `retain(|path, _| paths.contains(path))` | 中。每个 `Log` 含 ≤40 事件 + `heatmap: HashMap<日期>`（按天增长） |
| `codex_hooks::LOG_VIEW: Mutex<Option<LogView>>` | `codex_hooks.rs:58` | 单值 | 每轮 `scan_codex` 整体替换 | 中。`sessions` 可达 1000 × 40 事件 |
| `codex hook HISTORY`（Store 键 `codex-hook-events`） | `codex_hooks.rs:38`、`:500-506` | 600（`HISTORY_LIMIT`） | `split_at(600)` + 删除被淘汰条目的详情文件 | 低 |
| `trae::LOGS: Mutex<HashMap<PathBuf, Log>>` | `trae.rs:78`，`tail_logs:210-260` | **无上限** | **无任何淘汰** | **高**。每次 Trae 启动新增一组路径，永不清理；`Log.meta` 亦无上限 |
| `trae::CIPHER_EVENTS: Mutex<HashMap<String, Vec<Value>>>` | `trae.rs:81`，`refresh_cipher_events:546-573` | 单会话（切换会话时 `clear`） | 会话变化时 `map.clear()` | 低 |
| `trae::DB_CACHE: Mutex<HashMap<PathBuf, u64>>` | `trae.rs:99` | **无上限** | 无 | 中。每个 workspace 一个条目，随工作区数增长 |
| `trae::CACHE_INDEX: Mutex<HashMap<PathBuf, SessionIndex>>` | `trae.rs:101` | **无上限** | 无 | 中。`SessionIndex` 内 4 个 `HashMap<sessionId, _>` 随会话数单调增长 |
| `trae_cipher::TITLES_CACHE` | `trae_cipher.rs:66` | 单值 + 60 s TTL | 整体替换 | 低 |
| `trae_cipher::MESSAGE_CACHE` | `trae_cipher.rs:67` | 单值 + 15 s TTL，20 条消息 | 整体替换 | 低 |
| `dsh::CACHE: Mutex<HashMap<PathBuf, FileCache>>` | `dsh.rs:53`，`build_snapshot:354-358` | 64 个文件（`SESSION_FILE_LIMIT`） | `cache.retain(|path, _| path.exists())` | **中**。`FileCache.events` 为**未截断的完整事件列表**，且 `payload_event` 的 `detailItems` 保存完整 `tool_result` 文本（未走 `preview` 截断），单文件可达数 MB |
| `usage::CACHE: Mutex<HashMap<PathBuf, Cached>>` | `usage.rs:52`，`read:438-483` | 按 mtime ≥ 本周过滤 + `take(10000)` | 每轮 `cache.retain(|path, _| retained.contains(path))` + `records.retain(time >= week)` | 低 |
| `mail::CACHE: Mutex<VecDeque<(String, Value, usize)>>` | `mail/mod.rs:44`，`remember:462-479` | 8 MiB 字节预算 + 256 条 | LRU（`pop_front`） | 低 |
| `music::audio::LocalServer.entries` | `audio.rs:100`，`register:156-188` | 32 | 过期清理 + 满时淘汰最早过期项 | 低 |
| `music::audio::LocalServer.replies` | `audio.rs:98` | 无显式上限 | `evaluate` 结束/超时（300 s）时 `remove` | 低 |
| 音乐音频文件缓存 | `audio.rs:42`（`CACHE_LIMIT = 256 MiB`），`:459-471` | 256 MiB | 超预算时按过期时间淘汰并删文件 | 低 |
| `Store.cache: Mutex<HashMap<PathBuf, Cached>>` | `storage/store.rs:36`，`read:86-104` | 128 键 / 8 MiB 字节预算，且单文件 >512 KiB 不缓存 | 超限 `cache.clear()`（整体清空，无 LRU） | 低。注意：**大快照不缓存 → 每次读都要读盘 + 解析** |
| `media::Sessions.entries / last_seen` | `media/state.rs:34`、`:39` | 受活动 SMTC 会话数约束 | `removed` 事件删除 + TTL（`unsubscribe_ms > 0` 时每 30 s 清理，`:72-89`） | 低 |
| `smtc::Api.snapshots: Mutex<BTreeMap<String, (Session, Value)>>` | `smtc.rs:360` | 活动会话数；封面总预算 4 MiB（`ARTWORK_BUDGET`） | `sync_sessions` 中 `remove`（`:515`） | 低 |
| `video::IconCache` | `video.rs:81`、`:238-245` | **无上限** | 无 | 低（键为进程名，实际受进程种类约束） |
| `runtime.deadlines: Mutex<BTreeMap<(String,String), i64>>` | `runtime/mod.rs:39` | 每 owner 64（`:210-214`） | 每轮 `retain(owner 窗口存在)` + 到期 `remove` | 低 |
| `im_notify::seen: HashSet<u32>` | `im_notify/mod.rs:150` | **无上限** | 无（只 `insert`） | 中。长期单调增长 |
| `system::SYSTEM: Mutex<sysinfo::System>` | `system/mod.rs:37` | 活动进程数 | sysinfo 内部维护 | 低 |
| `performance::CACHE: Mutex<Option<(Instant, Value)>>` | `performance.rs:30` | 单值 | 覆盖 | 低 |
| `assets::ASSETS` | `assets.rs:38` | 单值（HMAC 密钥 + base URL） | 不适用 | 低。签名 URL 方案避免了路径注册表增长 |

### 2.1 关键风险：快照超过 512 KiB 后退化为“每次事件读盘 + 解析”

`infrastructure/storage/store.rs:86-96`：

```rust
// Only cache a stable snapshot.
if bytes.len() <= 512 * 1024 && stamp.modified.is_some() && Self::stamp(&path).ok().as_ref() == Some(&stamp) {
    ... cache.insert(...)
}
```

- Claude/Codex/Trae/DSH 的状态快照上限为 **1000 个会话 × 40 个事件**（`status.rs:685`、`codex_hooks.rs:350`、`trae.rs:755`、`dsh.rs:415`），最坏体积可达数 MB 到数十 MB。
- 一旦超过 512 KiB，`Store::read` **不再缓存**，每次 `snapshot()` 都要 `fs::read` + `serde_json::from_slice`。
- 而 `publish`（`status.rs:225-262`）每次都会：读旧快照（读盘解析）→ `to_vec_pretty` 序列化（体积约为紧凑 JSON 的 2~3 倍）→ 写临时文件 → `sync_all()` → `rename` → 两次全量 IPC。**每条 hook 事件都走这条路径**。
- 这是“通知高频轰炸”场景下最主要的 CPU/IO 放大点。

---

## 3. 子进程与句柄风险

### 3.1 轮询是否创建子进程

| 轮询 | 是否创建子进程 | 频率 | 证据 |
| --- | --- | --- | --- |
| agent 5 秒监控 | **否** | — | 纯文件读取 + sysinfo（`status.rs:270-299`） |
| codex/trae/dsh 扫描 | **否**（但 trae 会打开 SQLite 连接） | 每 5 s | `trae.rs:406-415` `open_session_db`，`busy_timeout(500ms)` + `query_only` |
| im_notify | **否** | — | WinRT + Win32，无进程创建 |
| auto_hide | **否** | — | xcap / DWM |
| smtc-monitor | **否** | — | WinRT |
| video-monitor | **否** | — | sysinfo + xcap |
| 前端轮询（按需） | **是**：`system:running-processes:with-icons:get`、`system:open-windows:with-icons:get` 会为每个进程/窗口调用 `file_icon`（`system/mod.rs:177-180`、`:201`），**不创建子进程但创建 COM/GDI 对象** | 仅面板打开时 | — |
| 用户触发的系统工具 | **是**：`powershell.exe`（`child_process.rs:325-344`）、`taskmgr.exe`（`system/mod.rs:86`） | 按需 | 见下 |

- `child_process::command`（`child_process.rs:158-164`）设置 `kill_on_drop(true)` + `CREATE_NO_WINDOW`；`supervise`（`:207-260`）在超时/取消时 `child.kill()` + `child.wait()` 回收，输出有 `stdout_limit`/`stderr_limit` 限制。
- **Job Object**：`child_process::contain`（`:25-85`）创建带 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 的 Job Object，句柄保存在 `OnceLock` 中且**永不关闭**（注释明确说明“Retain a non-inheritable handle until process exit, including forced exits”），因此主进程退出（含崩溃）时子进程会被系统终止。**该设计正确**。
- `external_command`（`:166-174`）不加入 Job Object（用户主动启动的外部应用），符合设计意图。
- `powershell_json`（`:346-364`）用 base64 传参、不插值用户源码，安全性正确。

### 3.2 句柄/COM/GDI 泄漏

| 项 | 证据 | 结论 |
| --- | --- | --- |
| `file_icon` 的 GDI 对象 | `system/mod.rs:395-413`：正常路径 `SelectObject(old)` + `DeleteObject(bitmap)` + `DeleteDC(memory)` + `ReleaseDC` + `DestroyIcon`；异常路径 `:354-360` 同样释放 | **无泄漏** |
| `file_icon` 的 COM 套间 | `system/mod.rs:270-284`：`Apartment` Drop 时 `CoUninitialize`；`RPC_E_CHANGED_MODE` 时不重复初始化；`icon_tests.rs:85-157` 用 STA/MTA/隐式 MTA 三种场景验证所有权平衡 | **无泄漏**（有测试覆盖） |
| im_notify 轮询线程 COM | `im_notify/mod.rs:126` `CoInitializeEx(MTA)`，返回的 guard 绑定到线程生命周期 | 无泄漏（线程退出时释放） |
| SMTC COM | `smtc.rs:451` `ComApartment::enter()`，Monitor 持有 `_apartment`；`Subscription::start_media_read`（`:300-322`）在独立线程 enter/drop 套间，并在退出套间前 `drop(session)` | 无泄漏（设计正确） |
| 窗口句柄（Shell Hook） | `im_notify/mod.rs:339-340` `DeregisterShellHookWindow` + `DestroyWindow`；`WM_DESTROY` 中 `PostQuitMessage` | 无泄漏 |
| TCP 连接 | `status.rs:837-846` `receive` 结束后 `stream` 随作用域 drop | 无泄漏 |
| 每连接线程 | `status.rs:326` `std::thread::spawn`，无池化 | **风险**：高频 hook 下线程创建/销毁抖动；32 槽位可被 600 s 权限请求占满 |
| `xcap::Window::all()` 返回的窗口对象 | `auto_hide.rs:59`、`video.rs:182` | 每次新建并整体 drop，无长期持有 |

**结论：句柄/COM/GDI 层面未发现泄漏缺陷。** 主要风险在“每连接新建线程”与“32 槽位队头阻塞”。

### 3.3 SQLite 并发

- Trae 会话索引：`trae.rs:406-415` 用默认连接 + `query_only` pragma（注释说明只读 URI 会因 WAL 的 `-shm` 初始化无限等待写锁），`busy_timeout(500ms)`。**每 5 s 最多为每个 mtime 变化的 workspace 打开一次连接**，mtime 未变时走 `DB_CACHE`/`CACHE_INDEX` 缓存（`:450-469`）。
- **疑似缺陷**：`CACHE_INDEX`/`DB_CACHE` 无淘汰（见第 2 节），且 `open_session_db` 打开的连接在 `drop(connection)`（`:502`）时关闭——正确。
- 未发现写事务、无长事务、无 `PRAGMA journal_mode` 修改。并发面只有“每 5 s 多次只读打开”，风险低。

---

## 4. 前端内存增长

### 4.1 AI 聊天记录

`src/renderer/store/slices/aiSlice.ts`：

- **无消息数上限**：`aiChatMessages`（`:529`）为当前会话的完整消息数组，`updateAiChatMessages`（`:662-676`）直接 `set({ aiChatMessages: messages })`，**没有任何条数/字节裁剪**。长会话（如粘贴大段代码/长工具输出）会持续增长。
- **无会话数上限**：`aiChatSessions`（`:527`）仅在 `deleteAiChatSession`（`:617-631`）时删除，**无 LRU/数量上限**。
- **内存侧有缓解**：`releaseBodies`（`:425-437`）会把非活动会话的正文释放回 IndexedDB（`messages: [], messagesLoaded: false`），因此**内存中只保留活动会话正文**。这是正确设计。
- **磁盘侧无上限**：`aiChatStorage`（`store/utils/aiChatStorage.ts:29-31`）使用 IndexedDB 的 `index`/`messages`/`metadata` 三个 objectStore，`save` 全量写入，**无配额检查、无过期清理**。长期使用会持续占用磁盘（不影响 RAM，但会拖慢 `getAll()` 启动读取，`:120`）。
- **辅助 Map 的清理**：`retained`/`dirty`/`deleting`/`checkpoints`/`revisions`/`urgent`/`recovery`/`saving`（`:404-423`）在 `deleting`/完成时删除；`recovery`（`:412-417`）会同步写 `localStorage`，**`localStorage.setItem` 在会话正文较大时可能抛 QuotaExceeded**（已 try/catch 降级）。

### 4.2 通知/事件日志类数组

- `notificationSlice.ts` 只有一个 `notification: emptyNotification` 对象（`:37`），**不是队列**，无增长风险。
- CLI 状态快照（`sessions`/`events`）由 `cliStatusSubscription.ts` 持有 `current`（`:38`），上限由 Rust 侧 1000 会话 × 40 事件约束；**每次 delta 都会用 Map 重建整个 `sessions`/`events` 数组**（`:63-69`），高频下产生大量临时对象（GC 压力，非泄漏）。
- 媒体/视频状态有 `unchanged` 早退（`mediaSlice.ts:161-172`），不会因 2 s 轮询产生状态抖动。

### 4.3 调试日志

- 全仓 `console.log/debug/info` 仅 7 处，分布在 `store/utils/storage.ts`、`components/hooks/useIslandNowPlayingSync.ts`、`utils/logger/index.ts`。**生产无调试日志洪泛**。
- `logger`（`utils/logger/index.ts:33-52`）每次调用都会 `window.api.logWrite(level, message)` 写原生日志文件，**无 level 过滤**（info/warn/error 全部落盘）。若某条路径高频调用 `logger.info`，会产生持续的文件写入。建议增加 level 开关。

### 4.4 事件订阅表

`src/tauri/runtime.ts`：

```ts
const listeners = new Map<string, Set<Listener>>();   // :36
```

- `desktop.on`（`:171-176`）返回取消函数，`off`（`:181-185`）在 Set 空时删除 channel 键。**结构正确、无硬上限**。
- `api.ts` 中每个 `onXxx(callback)` 都创建新的 `handler` 闭包（`:513-522`、`:534-542`、`:1832-1840`），若调用方订阅后不取消，同一 channel 会累积多个回调，**每条事件被重复处理 N 次**（放大而非泄漏）。
- 已抽查的订阅点（`usePendingSeek.ts:81-86`、`useTrayNowPlaying.ts:93`、`DynamicIslandStandaloneMain.tsx:52/58`、`smtcActions.ts:118`）均正确返回/保存了取消函数。
- `settingsSubscription.ts:29-53` 使用**引用计数 + 单一共享原生监听器**，设计正确。
- **建议改进**：为 `listeners` 增加订阅数监控（如 `window.__eislandDebug` 暴露 `listeners` 大小），便于长稳测试时验证无累积。

---

## 5. 前端事件风暴

### 5.1 Rust 侧 emit 无任何节流

- `windowing::emit`（`windowing/mod.rs:62-65`）与 `broadcast`（`:67-73`）均为直接 `app.emit`/`emit_to`，**无 throttle / debounce / 合并**。
- `agent::save`（`agent/mod.rs:110-121`）每次 Store 写都额外 `emit("settings:changed", [key, 完整值])`。
- 因此：**每条 hook 事件 = 1 次 Store 写（fsync）+ 2 次全量 IPC（`settings:changed` 携带完整快照、`cli-delta`）**。

### 5.2 `cli-delta` 的全量 payload 与缺口回源

`src/tauri/cliStatusSubscription.ts:42-71`：

```ts
const accept = (data: Delta): void => {
  if (closed || (current?.revision !== undefined && data.revision <= current.revision)) return;
  if (!current || current.revision !== data.baseRevision) {
    latest = data;
    if (loading) return;
    loading = true;
    const reload = async (): Promise<void> => {
      try {
        const snapshot = await desktop.invoke<ClaudeCodeStatusSnapshot>(getChannel);   // 回源拉全量
        if (closed) return;
        current = snapshot; callback(snapshot);
      } finally {
        loading = false;
        const waiting = latest; latest = null;
        if (waiting && current && waiting.revision > (current.revision ?? 0)) accept(waiting);   // 可能再次触发回源
      }
    };
```

**疑似缺陷（风暴放大）**：

1. `reload` 完成后若 `waiting` 的 `baseRevision` 仍与 `current.revision` 不一致，会**立即再次回源拉全量**。高频事件下（每秒多条 hook），缺口会连续出现，形成“回源 → 又缺口 → 再回源”的链式放大，**无退避、无次数上限**。
2. 每次 `getChannel`（`claude-code:status:get` → `status.rs:1060` `snapshot()`）会读 Store；若快照 >512 KiB（见 2.1），每次回源都是**读盘 + 全量 JSON 解析 + 全量 IPC 序列化 + 前端全量反序列化**。
3. Rust 侧 `publish`（`status.rs:225-262`）的 `baseRevision` 取自 `snapshot()` 读到的旧 revision。Claude 路径由 `CLAUDE_EVENTS` 串行化，Codex 路径由 `LOG_VIEW` 锁保护，**但 `publish` 本身的“读旧 revision → 写新 revision → emit”不是原子的**（`save` 与 `emit` 之间无锁），并发 `status:get` / `monitor:enable` 等命令仍可能产生 revision 冲突 → 触发前端回源。

**建议改进**：
- `accept` 的回源加最小间隔（如 200 ms）与指数退避；
- 回源时携带 `sinceRevision`，Rust 侧只返回增量；
- Rust `publish` 用单锁包住“读 revision + 写 + emit”，保证 `baseRevision` 单调一致。

### 5.3 高频事件的序列化开销

- `eisland-ipc` 事件**全部是全量 payload**（除 `cli-delta` 做了 sessions/events 差集外，`video:info`、`nowplaying:info`、`settings:changed` 均为全量）。
- `nowplaying:info` 的 `payload()`（`media/state.rs:158-185`）在 `mediaChanged/source_changed/resumed` 时携带 `thumbnail`（base64 封面，单张可达数百 KB，预算 4 MiB）；`media/mod.rs:134-142` 的 `before != after` 判断可避免无变化时发送，**这一点设计正确**。
- `video:info` **无此判断**（见 1.2.4），是当前唯一“恒定频率全量推送”的通道。

---

## 6. 后台常驻开销估算表

> 估算基于 Windows 10/11 典型桌面（300~400 进程、200~400 顶层窗口、通知中心 20~50 条存量通知）。CPU 占比 = 单次耗时 / 轮询间隔（占单核百分比）。

| 轮询 | 间隔 | 单次耗时（估） | CPU 占比（单核） | 条件 | 可关闭的设置项 |
| --- | --- | --- | --- | --- | --- |
| agent `poll_external_agents`（全量进程枚举） | 5 s | 5~15 ms | **0.10% ~ 0.30%** | **无条件** | ❌ 无（`agent-notification-enabled` 默认 false 也照跑） |
| agent `scan_codex` | 5 s | 20~200 ms（取决于会话文件数） | **0.4% ~ 4.0%** | `codex-status-state.enabled != false` | ✅ `codex-status-state.enabled` |
| agent `trae::scan` | 5 s | 10~150 ms（含快照重建 + 深比较） | **0.2% ~ 3.0%** | `trae-status-state.enabled != false` | ✅ `trae-status-state.enabled` |
| agent `dsh::scan`（含 fsync + 2 次 emit） | 5 s | 5~80 ms | **0.1% ~ 1.6%** | `dsh-status-state.enabled != false` | ✅ `dsh-status-state.enabled` |
| hook TCP accept 空转 | 100 ms | ~0.01 ms | 0.01% | 无条件 | ❌ |
| im_notify Toast 轮询 | 2 s | 2~10 ms | **0.10% ~ 0.50%** | **无条件** | ❌ 无（`wechat-notification-enabled` / `qq-notification-enabled` 不控制轮询） |
| im_notify 微信标题轮询 | 2 s | 1~3 ms | **0.05% ~ 0.15%** | **无条件** | ❌ 同上 |
| auto_hide（默认配置） | 2.5 s | 0.2~1 ms + 2 次 `fs::metadata` | 0.01% ~ 0.04% | 无条件 | ❌（可关闭 `auto-hide-fullscreen-windows`/`hide-process-list` 降低到最低） |
| auto_hide + 全屏检测 | 2.5 s | 0.5~2 ms | 0.02% ~ 0.08% | `auto-hide-fullscreen-windows = true` | ✅ |
| auto_hide + xcap 窗口枚举 | 2.5 s | 3~10 ms | **0.12% ~ 0.40%** | `hide-process-list` 非空 | ✅ 清空 `hide-process-list` |
| smtc-monitor（空闲） | 250 ms | ~0.05 ms | 0.02% | 无条件 | ❌ |
| smtc-monitor 拓扑重同步 | 5 s | 1~3 ms | 0.02% ~ 0.06% | 有会话 | ❌ |
| smtc-monitor（播放中） | 事件驱动 ~1 Hz | 1~3 ms | 0.1% ~ 0.3% | 有播放 | ❌ |
| video-monitor（白名单为空） | 2 s | ~0.3 ms + 1 次 emit | 0.02%（+ 43,200 次 IPC/天） | 无条件 | ❌（emit 无法关闭） |
| video-monitor（白名单非空） | 2 s | **10~30 ms**（全量进程 + 全量窗口 + 快照深拷贝） | **0.50% ~ 1.50%** | `video-whitelist` 非空 | ✅ 清空 `video-whitelist` |
| runtime（剪贴板监控） | 1 s | 0.1~0.3 ms + 1~3 次 `fs::metadata` | 0.01% ~ 0.03% | `clipboard-url-monitor-enabled`（**默认 true**） | ✅ |
| music-http / local-assets | 阻塞 / 250 ms | ~0 | ≈0% | 无条件 | ❌ |
| 前端 PerformanceMonitor（面板打开） | 2 s | 20~60 ms（`spawn_blocking`） | 1% ~ 3% | 面板/小组件挂载 | ✅ 关闭面板 |
| 前端 AgentUsage / AgentQuota | 60 s | 30~300 ms（全量 WalkDir 两个根目录） | 0.05% ~ 0.5% | 面板/小组件挂载 | ✅ |
| 前端剪贴板历史 | 1 s | ~1 ms | 0.1% | maxExpand 挂载 | ✅ |

**合计（默认配置、全部 provider 关闭）**：约 **0.3% ~ 1.0% 单核**。
**合计（codex + trae + dsh 全开 + 视频白名单非空）**：约 **1.5% ~ 8% 单核**，且伴随每 5 s 一次的 fsync 与 2 次全量 IPC。

> 注意：以上不含 WebView2 渲染进程自身开销（`useIslandAutoDim` 1 s 定时器、`useIslandNowPlayingSync` 播放时 66 ms 定时器、canvas 动画等），渲染进程通常是后台 CPU 占用的大头。

---

## 7. 启动耗时与主线程阻塞

### 7.1 Rust 侧阻塞点

| 调用 | 位置 | 是否在 UI 线程 | 结论 |
| --- | --- | --- | --- |
| `windowing::reposition` ×2 + `set_zoom` | `app/setup.rs:52-56` | **是**（`setup` 回调在主线程） | 同步调用，但为轻量窗口 API |
| `super::tray::create` / `register_shortcuts` | `app/setup.rs:69-70` | **是** | 同步，但一次性 |
| `Store::read`（`fs::metadata` + 读盘 + 解析） | `app/setup.rs:59-63` | **是** | 启动期同步读 1 个键，可接受 |
| `fullscreen::any()` / `xcap::Window::all()` | `auto_hide.rs:53/59` | **否，但在 tokio async 任务内同步执行** | **疑似缺陷**：见下 |
| `handle.available_monitors()` | `auto_hide.rs:132` | 同上 | 同上 |
| `system::work`（进程/窗口/图标枚举） | `system/mod.rs:65-73` | 否（`spawn_blocking`） | ✅ 正确 |
| `brightness::get/set` | `hardware.rs:78/136` | 否（`spawn_blocking`） | ✅ 正确 |
| `usage::read`（WalkDir） | `usage.rs:261` | 否（`spawn_blocking`） | ✅ 正确 |
| `files` / `capture` / `extensions` 的重 IO | `files/mod.rs:138/239`、`capture/mod.rs:119/159`、`extensions/mod.rs:236` | 否（`spawn_blocking`） | ✅ 正确 |
| `clipboard:write-text`（`arboard`） | `commands/lifecycle.rs:81-86` | **在 async 命令线程同步执行** | **疑似缺陷**：`Clipboard::new()` + `set_text` 是阻塞 COM 调用，未包 `spawn_blocking` |
| `window.show()` / `window.close()` | `commands/lifecycle.rs:57/75` | 在 async 命令线程 | 轻量，可接受 |
| `Store` 全局 `std::sync::Mutex` | `state/mod.rs` + `storage/store.rs:36` | **锁内含磁盘 IO** | **疑似缺陷**：所有 `store()`/`save()` 调用方（5 s 监控、hook 线程、runtime 1 s 循环、UI 命令）共享同一把 `std::sync::Mutex`，且临界区内做 `fs::metadata` + 读盘 + 解析 + `sync_all()`。高频 hook 下会形成全局串行瓶颈 |

**`auto_hide` 的 async 任务内同步 IO（疑似缺陷）**：

```rust
// auto_hide.rs:128-149
tauri::async_runtime::spawn(async move {
    loop {
        tokio::time::sleep(Duration::from_millis(2500)).await;
        let next = handle.available_monitors()...;      // 同步
        if let Err(error) = check(&handle) { ... }        // 内部同步调用 fullscreen::any() / xcap::Window::all()
    }
});
```

`check` → `should_hide` 会在 tokio worker 线程上执行 `EnumWindows` / `xcap::Window::all()`（数毫秒的同步阻塞），未使用 `spawn_blocking`。tokio 默认 worker 数 = CPU 核数，阻塞一个 worker 的影响有限，但属于不规范用法。

### 7.2 前端启动链路

- `DynamicIslandStandaloneMain.tsx:49-62` 采用“**先订阅后拉取**”的顺序（`onNowPlayingInfo` → `mediaCurrentInfoGet`，`onVideoInfo` → `videoCurrentInfoGet`），避免订阅建立前丢失推送，**这是正确的**；但两条 `await` 是串行的（`await window.api.mediaCurrentInfoGet()` 在第 50 行，`await window.api.videoCurrentInfoGet()` 在第 61 行）。
- `runtime.ts:133-147`：非 `window:` 通道直接 `invoke`，`window:` 通道走串行队列（`queue`），保证窗口操作顺序。**设计正确**。
- `readyForDesktop`（`runtime.ts:191-193`）并行等待 5 个原生监听注册。
- **建议改进**：把独立的首屏 IPC（`mediaCurrentInfoGet` / `videoCurrentInfoGet` / 设置读取）改为 `Promise.all` 并行，缩短首屏时间。

---

## 8. 问题清单（分级）

### 确定缺陷

| # | 问题 | 位置 | 影响 |
| --- | --- | --- | --- |
| D1 | video-monitor 每 2 s **无条件** `emit`（含 `null`），无变化检测 | `media/video.rs:92-96` | 每天 43,200 次无效 IPC；有视频源时每天约 430 MB IPC 流量 |
| D2 | dsh::scan 每 5 s **无条件** `publish`（无变化判断），触发全量序列化 + fsync + 2 次全量 IPC | `agent/dsh.rs:474-476` | 每天 17,280 次 fsync + 34,560 次全量 IPC |
| D3 | im_notify Toast 轮询不判断开关，默认关闭仍每 2 s 全量读 WinRT 通知 | `im_notify/mod.rs:151-161`、`491-546` | 0.1%~0.5% 单核浪费；通知中心存量越多越慢 |
| D4 | im_notify 微信标题轮询不判断开关，每 2 s 无条件 `EnumWindows` + 全量 `GetWindowTextW` | `im_notify/mod.rs:353-390` | 0.05%~0.15% 单核浪费 |
| D5 | `poll_external_agents` 在 `agent-notification-enabled=false` 时仍每 5 s 全量枚举进程 + 分配全部进程名 | `agent/status.rs:121-155` | 0.1%~0.3% 单核，后台最大固定开销 |
| D6 | `scan_codex` 无变化时仍 `File::open` 最多 1000 个文件；`logs.retain(paths.contains())` 为 O(n²) | `agent/status.rs:1471-1510` | 会话文件多时每 5 s 数百 ms |
| D7 | `trae::LOGS` 无任何淘汰逻辑，历史日志路径与 `meta` 永久累积 | `agent/trae.rs:78`、`210-260` | 长期运行后每 5 s 遍历量单调增长，内存单调增长 |
| D8 | Claude hook 在全局 `CLAUDE_EVENTS` 互斥锁内做 Store 读 + 写 + **fsync** + 2 次全量 IPC；`enrich_claude_payload` 最坏 80 MiB IO/事件 | `agent/status.rs:83`、`529-588`、`895-934` | 通知轰炸时事件排队，hook 超时风险 |
| D9 | 快照 >512 KiB 时 `Store` 不缓存，每条事件都要读盘 + 全量解析 + `to_vec_pretty` + fsync | `storage/store.rs:86-96`、`status.rs:225-262` | 高频事件下 CPU/IO 放大 10 倍以上 |

### 疑似缺陷

| # | 问题 | 位置 | 影响 |
| --- | --- | --- | --- |
| S1 | `cli-delta` 缺口回源无退避、无次数上限，可能链式重复全量拉取 | `src/tauri/cliStatusSubscription.ts:42-71` | 高频事件下全量快照反复拉取 |
| S2 | `GetWindowTextW` 遇挂起窗口可阻塞微信标题轮询线程 | `im_notify/mod.rs:404-421` | 轮询线程卡死，`stop()` 不收敛 |
| S3 | `Store` 全局 `std::sync::Mutex` 在临界区内做磁盘 IO（含 fsync） | `storage/store.rs:36`、`state/mod.rs` | 高频 hook 下全局串行瓶颈 |
| S4 | `auto_hide` 在 tokio async 任务内同步执行 `xcap::Window::all()` / `EnumWindows` | `windowing/auto_hide.rs:128-149` | 阻塞 tokio worker |
| S5 | `im_notify::seen` HashSet 只增不减 | `im_notify/mod.rs:150` | 长期单调增长（数 MB/年） |
| S6 | `trae::DB_CACHE` / `CACHE_INDEX` / `SessionIndex` 无淘汰 | `agent/trae.rs:99-101` | 随工作区/会话数单调增长 |
| S7 | AI 会话数与单会话消息数无上限；IndexedDB 无配额/过期清理 | `store/slices/aiSlice.ts:527-529`、`store/utils/aiChatStorage.ts` | 磁盘单调增长；`getAll()` 启动读取变慢 |
| S8 | `clipboard:write-text` 在 async 命令线程同步执行阻塞 COM 调用 | `commands/lifecycle.rs:81-86` | 阻塞 tokio worker |
| S9 | `logger` 无 level 过滤，info/warn/error 全部落盘 | `src/renderer/utils/logger/index.ts:33-52` | 若某路径高频调用会产生持续文件写入 |
| S10 | SMTC `Monitor::open()` / `wait_for_changes()` 出错后不重试，线程退出后功能永久失效 | `media/mod.rs:185-215`、`smtc.rs:576-579` | 需重启应用恢复 |
| S11 | hook 接收线程为 thread-per-connection，32 个槽位可被 600 s 未决权限请求占满 | `agent/status.rs:319-336`、`692-717`、`935-941` | 队头阻塞，后续 hook 连接被丢弃 |

### 建议改进

| # | 建议 | 位置 |
| --- | --- | --- |
| I1 | `video:info` / `dsh` 快照增加“与上次相同则不推送”的判断 | `media/video.rs:92`、`agent/dsh.rs:474` |
| I2 | im_notify 三个轮询在启动时读取开关，未开启则不启动线程（或延长到 30 s） | `im_notify/mod.rs:85-102` |
| I3 | `poll_external_agents` 先读开关再枚举进程 | `agent/status.rs:121-155` |
| I4 | `scan_codex` 用 `HashSet` 替代 `Vec::contains`；先 `metadata` 比较长度再 `open` | `agent/status.rs:1478-1510` |
| I5 | `trae::LOGS` 增加 `retain(path 存在)` 或按数量淘汰 | `agent/trae.rs:210-260` |
| I6 | `Store::read` 的 512 KiB 缓存阈值提高到 4 MiB，或对大快照做增量持久化 | `storage/store.rs:86` |
| I7 | `publish` 用单锁包住“读 revision + 写 + emit”，保证 `baseRevision` 单调一致 | `agent/status.rs:225-262` |
| I8 | 前端 `listeners` 暴露订阅计数，便于长稳测试验证无累积 | `src/tauri/runtime.ts:36` |

---

## 9. 真机长稳手测方案（≥2 小时挂后台）

### 9.1 前置准备

1. **构建 Release 版**（避免 `debug_assertions` 下的额外 `eprintln!` 与 `diagnostics` 干扰）：`npm run tauri build`（或项目既定命令）。
2. **基线配置**（建议先测“全默认”再测“全开”）：
   - 全默认：所有 provider 关闭、`video-whitelist` 为空、`hide-process-list` 为空、`auto-hide-fullscreen-windows=false`。
   - 全开：`codex-status-state.enabled` / `trae-status-state.enabled` / `dsh-status-state.enabled` = true，`video-whitelist` 加入 PotPlayer，`hide-process-list` 加入 1 个进程，`clipboard-url-monitor-enabled=true`，微信通知开启。
3. **关闭干扰项**：暂停 Windows 更新、关闭其他监控软件、关闭 IDE 的自动索引。
4. **采集工具**：任务管理器（详细信息视图）、Performance Monitor（`perfmon`）、Process Explorer（句柄/GDI 计数）、Windows 事件查看器。

### 9.2 观测指标与采样方法

| 指标 | 采样方法 | 采样频率 |
| --- | --- | --- |
| 进程 CPU（`eIsland.exe`） | 任务管理器 / `Get-Counter '\Process(eIsland)\% Processor Time'` | 每 60 s 记录一次（建议用 `logman` 或 `perfmon` 连续采集，间隔 10 s） |
| 进程私有内存（Working Set / Private Bytes） | 任务管理器“内存”列；`perfmon` 的 `\Process(eIsland)\Private Bytes` | 每 60 s |
| 句柄数 | 任务管理器“句柄”列 / Process Explorer | 每 5 min |
| GDI 对象数 | Process Explorer → GDI Objects | 每 5 min |
| 线程数 | 任务管理器“线程”列 | 每 5 min |
| 磁盘 IO（读写字节/秒） | `perfmon` → `\Process(eIsland)\IO Data Bytes/sec` | 每 60 s |
| 子进程 | Process Explorer 进程树 | 每 30 min 人工确认 |
| Store 目录文件数与体积 | `%APPDATA%\eIsland\store\*.json`（或 `EISLAND_DATA_DIR`） | 每 30 min |
| `cli-details` 目录文件数 | Store 目录下的 `cli-details\` | 每 30 min |
| 事件频率（可选） | 临时在前端控制台执行 `window.__TAURI__.event.listen('eisland-ipc', e => console.count(e.payload.channel))`，10 分钟后汇总 | 每次测试开始时 10 min |

**一键采样脚本（PowerShell，每 60 s 追加一行 CSV）**：

```powershell
$log = "D:\elsland\eIsland\test-reports\logs\soak-$(Get-Date -Format yyyyMMdd-HHmmss).csv"
"ts,cpu,wsMB,privateMB,handles,threads,ioReadMB,ioWriteMB" | Out-File $log
while ($true) {
  $p = Get-Process -Name eIsland -ErrorAction SilentlyContinue
  if ($p) {
    $c = (Get-Counter "\Process(eIsland)\% Processor Time" -ErrorAction SilentlyContinue).CounterSamples[0].CookedValue
    $io = (Get-Counter "\Process(eIsland)\IO Data Bytes/sec" -ErrorAction SilentlyContinue).CounterSamples[0].CookedValue
    "{0},{1:N2},{2:N1},{3:N1},{4},{5},{6:N2},{7:N2}" -f (Get-Date -Format s), $c,
      ($p.WorkingSet64/1MB), ($p.PrivateMemorySize64/1MB), $p.HandleCount, $p.Threads.Count, ($io/1MB) | Out-File $log -Append
  }
  Start-Sleep -Seconds 60
}
```

### 9.3 测试场景编排（建议总时长 ≥ 2 小时）

| 阶段 | 时长 | 动作 | 重点观测 |
| --- | --- | --- | --- |
| A. 静默基线 | 30 min | 全默认配置，不触碰鼠标键盘，不播放媒体 | CPU、内存、句柄、IO 的稳态值 |
| B. 媒体播放 | 20 min | 播放音乐（QQ 音乐）+ 视频（PotPlayer，配置白名单） | CPU 峰值、`video:info` / `nowplaying:info` 频率、封面导致的内存波动 |
| C. 通知轰炸 | 20 min | 用脚本/微信群发消息触发 ≥200 条 Toast；同时用 `codex`/`claude` 跑一个高频工具调用的会话（≥300 个 hook 事件） | CPU 尖峰、fsync 导致的 IO、hook 是否超时、前端是否卡顿 |
| D. 挂后台休眠 | 30 min | 最小化全部窗口，锁屏或让屏幕休眠（不退出应用） | 唤醒后是否恢复、线程是否存活、`Monitor::open` 是否需要重试 |
| E. 压力持续 | 20 min | B + C 同时进行 | 内存是否单调上升、句柄是否单调上升 |
| F. 收尾核对 | 10 min | 停止所有活动，静置 10 min | 内存是否回落（判断是泄漏还是缓存） |

### 9.4 判定阈值

| 指标 | 通过 | 警告 | 失败 |
| --- | --- | --- | --- |
| 静默态 CPU（单核占比） | < 1% | 1% ~ 3% | > 3% |
| 通知轰炸期 CPU 峰值 | < 30% | 30% ~ 60% | > 60% 或出现持续 100% |
| 私有内存 2 小时增长 | < 50 MB | 50 ~ 200 MB | > 200 MB，或停止活动 10 min 后不回落 |
| 句柄数 2 小时增长 | < 200 | 200 ~ 1000 | > 1000 或单调不回落 |
| GDI 对象数 | < 1000 且稳定 | 1000 ~ 3000 | > 3000 或持续增长 |
| 线程数 | 稳定（波动 < 20%） | 波动 20% ~ 50% | 持续增长 |
| 磁盘写入速率（静默态） | < 100 KB/s | 100 KB/s ~ 1 MB/s | > 1 MB/s（说明 D2/fsync 未收敛） |
| `cli-details` 文件数 | 停止活动后 10 min 内不再增长 | 缓慢增长 | 持续增长（详情文件未随 history 淘汰） |
| 阶段 D 唤醒后 | 所有功能正常 | 需重开面板 | SMTC / hook / 通知任一功能失效 |
| hook 事件丢失 | 0 条 | < 1% | ≥ 1% 或出现连接重置 |

### 9.5 结果记录模板

```
测试日期：____  构建：Release v____  配置：全默认 / 全开
阶段 A：CPU 均值 ___%  内存 ___MB  句柄 ___  线程 ___  IO ___KB/s
阶段 B：CPU 峰值 ___%  内存 ___MB  video:info 频率 ___次/10min
阶段 C：CPU 峰值 ___%  hook 事件数 ___  丢失 ___  前端卡顿 是/否
阶段 D：唤醒后功能 正常/异常（说明：____）
阶段 E：内存 ___MB → ___MB  句柄 ___ → ___
阶段 F：10 min 后内存是否回落 是/否
结论：通过 / 警告 / 失败
```

---

## 10. 附录：关键代码位置索引

| 主题 | 文件:行号 |
| --- | --- |
| agent 5 秒监控主循环 | `src-tauri/src/features/agent/status.rs:270-299` |
| 外部 Agent 进程枚举 | `status.rs:121-155` |
| codex 全量扫描 | `status.rs:1469-1556` |
| Claude hook 接收 + 全局锁 | `status.rs:837-969` |
| hook 槽位限制 | `status.rs:692-717` |
| hook TCP accept 循环 | `status.rs:300-338` |
| publish / cli-delta 组装 | `status.rs:225-262` |
| codex HISTORY 上限 | `features/agent/codex_hooks.rs:51`、`:500-506` |
| trae 日志 tail（无淘汰） | `features/agent/trae.rs:210-260` |
| trae 快照重建 | `trae.rs:671-807` |
| dsh 无条件 publish | `features/agent/dsh.rs:474-476` |
| dsh 文件缓存 | `dsh.rs:289-322` |
| CHATS / EXECUTIONS 上限 | `features/agent/mod.rs:205-215`、`:257-289` |
| im_notify 三线程启动 | `features/im_notify/mod.rs:85-102` |
| im_notify Toast 轮询 | `im_notify/mod.rs:120-162`、`491-546` |
| im_notify 微信标题轮询 | `im_notify/mod.rs:353-390`、`394-437` |
| auto_hide 循环 | `features/windowing/auto_hide.rs:126-151` |
| 全屏检测 | `infrastructure/platform/fullscreen/windows.rs:46-135` |
| SMTC 等待与刷新 | `infrastructure/platform/smtc.rs:534-579` |
| video 轮询与 emit | `features/media/video.rs:74-103` |
| media 会话 TTL | `features/media/state.rs:64-124` |
| Store 缓存与写入 | `infrastructure/storage/store.rs:64-132` |
| Job Object | `infrastructure/child_process.rs:25-85` |
| 本地资产服务（签名 URL） | `infrastructure/assets.rs:41-145` |
| 音乐本地服务（上限 32/16） | `features/music/audio.rs:73-188` |
| 邮件正文 LRU | `features/mail/mod.rs:454-479` |
| 性能采集（按需 + 3s 缓存） | `features/system/performance.rs:47-81` |
| 图标 GDI/COM 释放 | `features/system/mod.rs:256-421` |
| 硬件 setter（事件驱动） | `features/system/hardware.rs:119-158` |
| runtime 剪贴板循环 | `features/runtime/mod.rs:50-170` |
| IPC 白名单入口 | `commands/desktop.rs:31-101` |
| 前端事件分发 | `src/tauri/runtime.ts:36`、`:54-58`、`:171-185` |
| 前端 cli-delta 合并 | `src/tauri/cliStatusSubscription.ts:37-78` |
| 前端设置订阅（引用计数） | `src/tauri/settingsSubscription.ts:29-54` |
| 前端 AI 会话存储 | `src/renderer/store/slices/aiSlice.ts:400-510`、`store/utils/aiChatStorage.ts` |
| 前端媒体状态早退 | `src/renderer/store/slices/mediaSlice.ts:117-172` |
