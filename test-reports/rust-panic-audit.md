# eIsland Rust 原生层 panic 风险与 unsafe 块审计报告

- 审计对象：`d:\elsland\eIsland\src-tauri\src\`（Tauri 2 + Rust，102 个 `.rs` 文件）
- 审计范围：`app/` `commands/` `features/` `infrastructure/` `shared/` `state/` 全量
- 审计方式：全量模式检索 + 逐点上下文研读。**未修改任何业务代码，未执行构建，未运行应用**
- 结论标记：`确定缺陷` / `疑似缺陷` / `建议改进` / `确定安全`
- IPC 可达性标记：`IPC 可达` / `网络可控` / `本地文件可控` / `内部路径，仅本模块数据`

---

## 0. 高危 panic 点汇总（按严重度排序）

| # | 问题 | 位置 | 标记 | 可达性 |
|---|------|------|------|--------|
| H1 | Trae SQLCipher B-tree 遍历对**环形页指针无 visited 集合**，缓存命中时 `MAX_PAGES` 保护失效 → 无限递归 → **栈溢出，进程 abort** | `features/agent/trae_cipher.rs:377-412`（`collect_rightmost`）、`415-465`（`walk`） | 确定缺陷 | IPC 可达（`trae:monitor:enable` / `trae:events:clear` / `trae:sessions:delete`）+ 5 秒监控线程自动触发 |
| H2 | `number()` 用 `clamp(min, max)`，当 `min > max` 时 **panic**；`start as u64 + 199` / `+ 1999` 在 `startLine` 接近 `u64::MAX` 时溢出 → release 下 wrap 使 `min > max`，**debug 与 release 均 panic** | `features/agent/tools.rs:36-38`（`number`）、`274-289`（`file.read.lines`） | 确定缺陷 | IPC 可达（`agent:local-tool:execute`） |
| H3 | 磁盘温度解析只校验 `bytes.len() < HEADER`（HEADER = 8），随后访问 `bytes[12..14]` → 驱动返回 8~13 字节短包时**越界 panic** | `infrastructure/platform/telemetry/windows.rs:274-291` | 确定缺陷 | IPC 可达（性能面板轮询 `system:*`）+ 后台采样 |
| H4 | `session["events"].as_array_mut().unwrap()` 对**已存在的持久化 session 无任何校验**；且 `session["phase"] = …`（`IndexMut`）在 session 元素非 object 时更早 panic | `features/agent/status.rs:673-681` | 确定缺陷 | IPC 可达（`store:write` 污染 `claude-code-status` → 任意 hook 事件触发） |
| H5 | 音频解密 key 用 `String::from_utf8_lossy` 生成，只校验**字节长度 == 32**，`&key[i*2..i*2+2]` 落在非 char boundary 时 panic | `features/music/decrypt.rs:86-100` | 确定缺陷 | 网络可控（qishui API 的 `auth` 字段） |
| H6 | 全部 216 处 `.lock().unwrap()` 无毒化处理；`layout.rs:143/201/388` 的 `state_size(...).unwrap()` 发生在**持有 `Desktop.inner` 锁期间** → 一旦触发即毒化，全应用窗口/存储连锁 panic | `features/windowing/layout.rs:143,201,388`；全项目 `.lock().unwrap()` | 建议改进 | 内部路径（当前被 `ok_or("Invalid island state")` 保护） |
| H7 | `read_raw_page` 中 `(no as u64 - 1)`，子页指针为 0 时**减法下溢**（debug panic / release wrap） | `features/agent/trae_cipher.rs:114-119` | 确定缺陷 | 本地文件可控（损坏的 Trae DB） |
| H8 | 下载任务持久化数据 `_parts[i].end` 缺失时 `end.unwrap()` panic；`_parts` 与 `_range` 一致性无校验 | `features/downloads/mod.rs:449,469,503-505` | 疑似缺陷 | IPC 可达（`store:write` 污染 `download-tasks` → `download:resume`） |
| H9 | 窗口子类化 `std::mem::transmute::<isize, WNDPROC>(original)`，未校验 `SetWindowLongPtrW` 返回 0 的情况 → 可能得到 null 函数指针 | `infrastructure/platform/window.rs:292` | 疑似缺陷 | 本机 API 返回值 |

> 根因说明：H1/H4/H8 的共同前提是「渲染层可写 store」+「Rust 侧对持久化数据无条件信任」。`commands/storage.rs` 的 `store:write` / `store:compare-and-swap` 允许前端写入任意合法 key（`infrastructure/storage/store.rs::path()` 仅校验非空、≤180 字符、`[A-Za-z0-9-_.]`、不含 `..`），因此 `download-tasks`、`claude-code-status`、`trae-status-snapshot`、`island-shape-mode` 等键均可被覆盖。

---

## 1. 汇总统计

### 1.1 模式计数（全量 102 个 `.rs` 文件）

| 模式 | 出现次数 | 涉及文件 | 说明 |
|------|----------|----------|------|
| `.unwrap()` | **743** | 65 | 含测试代码；其中 `.lock()/.read()/.write().unwrap()` 216 处 |
| `.expect(` | **7** | 6 | `app/mod.rs:78`、`infrastructure/http.rs`×2、`trae_cipher.rs`、`music/audio.rs`、`runtime/mod.rs`、`system/icon_tests.rs` |
| `panic!` / `unreachable!` / `todo!` / `unimplemented!` | **5** | 2 | **全部位于 `#[cfg(test)]` 模块内**，生产代码为 0 |
| `assert!` / `assert_eq!` | 大量 | 53 | 基本都在 `#[cfg(test)]` |
| `unsafe {` / `unsafe fn` / `unsafe impl` | **149** | 22 | 其中测试文件约 9 处（`system/icon_tests.rs` 7、`fullscreen/windows/tests.rs` 2），**生产代码约 140 处** |
| `.lock()/.read()/.write().unwrap()` | **216** | 40 | Mutex/RwLock 毒化风险面 |
| `thread::spawn` / `spawn_blocking` / `async_runtime::spawn` | **80** | 38 | 线程与任务派生点 |
| `catch_unwind` / `panic::set_hook` / `panic::take_hook` | **0** | 0 | **全项目无任何 panic 兜底** |
| `std::process::abort` | **0** | 0 | 无 |
| `std::process::exit` | **1** | 1 | `features/agent/status.rs:1585`，仅 hook CLI 子进程模式 |
| `[profile]` 段 / `panic = "abort"` / `overflow-checks` | **0** | — | `Cargo.toml` 无任何 `[profile]` 配置 |

### 1.2 按模块分布（`.unwrap()` 计数，含测试）

| 模块 | 计数 | 主要文件 |
|------|------|----------|
| `features/agent/` | 106 | `status.rs` 44、`trae.rs` 21、`mod.rs` 9、`codex_hooks.rs` 9、`dsh.rs` 7、`tools.rs` 4、`trae_cipher.rs` 4、`chat.rs` 3、`usage.rs` 3、`system_tools.rs` 2 |
| `features/updater/` | 65 | `tests.rs` 56（测试）、`mod.rs` 9 |
| `features/windowing/` | 60 | `layout.rs` 20、`visibility.rs` 11、`shortcuts.rs` 9、`auto_hide.rs` 6、`tray.rs` 5、`creation.rs` 3、`actions.rs` 3、`effects.rs` 3 |
| `features/media/` | 48 | `mod.rs` 41、`video.rs` 7 |
| `features/music/` | 46 | `audio.rs` 25、`window.rs` 5、`auth.rs` 4、`mod.rs` 4、`network.rs` 4、`decrypt.rs` 3、`business.rs` 1 |
| `features/wallpaper/` | 46 | `mod.rs` 20、`extraction.rs` 15（测试）、`video.rs` 11 |
| `features/system/` | 38 | `icon_tests.rs` 24（测试）、`hardware.rs` 7、`performance.rs` 6、`mod.rs` 1 |
| `features/mail/` | 32 | `mod.rs` 32 |
| `features/files/` | 29 | `mod.rs` 29 |
| `features/downloads/` | 24 | `mod.rs` 24 |
| `features/extensions/` | 19 | `mod.rs` 19 |
| `features/capture/` | 12 | `mod.rs` 11、`tools.rs` 1 |
| `features/settings/` | 11 | `autostart.rs` 9、`mod.rs` 2 |
| `features/runtime/` | 6 | `mod.rs` 6 |
| `features/images/` | 3 | `mod.rs` 3 |
| `infrastructure/` | 168 | `http.rs` 40、`storage/store.rs` 37、`archive.rs` 33、`assets.rs` 17、`storage/paths.rs` 10、`hashing.rs` 10、`child_process.rs` 9、`platform/smtc.rs` 9、`platform/window.rs` 2、`platform/window/drag.rs` 1 |
| `commands/` | 21 | `window_settings.rs` 9、`window.rs` 6、`debug.rs` 2、`storage.rs` 2、`input.rs` 1、`tray.rs` 1 |
| `state/` + `app/` | 5 | `state/mod.rs` 1、`app/setup.rs` 4 |

### 1.3 IPC 分发链（可达性判定基线）

```
前端 window.__TAURI__.core.invoke('desktop_ipc', {channel, args})
  └─ commands/desktop.rs::desktop_ipc (async, Result<Value>)
       ├─ features::agent::handles      → features/agent/mod.rs::handle
       │    ├─ codex:/claude-code:/trae:/dsh: → status::handle
       │    └─ agent:local-tool:execute  → local_tool → tools::execute
       ├─ services::handles             → commands/services.rs::handle
       │    └─ extensions / updater / images / runtime / mail / downloads
       │       / capture_tools / files / system / media / music / windowing
       ├─ settings::handles / input::handles / …
       └─ Err("Unknown native desktop operation: {channel}")
```

---

## 2. IPC 可达的高危 panic 点详表

### H1 — Trae B-tree 环形页指针导致无限递归栈溢出（进程 abort）

| 项 | 内容 |
|----|------|
| 位置 | `features/agent/trae_cipher.rs:377-412`（`collect_rightmost`）、`415-465`（`walk`） |
| 代码 | `fn walk(&mut self, root: u32, rows: &mut Vec<Vec<u8>>) -> Option<()> { if self.cache.len() > MAX_PAGES { return None; } let page = self.page(root)?; … for child in children { self.walk(child, rows)?; } }` |
| 触发条件 | Trae 本地库 `%APPDATA%\...\ModularData\ai-agent\database.db` 的 B-tree 内部页存在环（A→B→A）。`self.page()` 命中 `self.cache` 时**不插入新条目**，`cache.len()` 不再增长，`MAX_PAGES`（4096）保护失效 → 无限递归 |
| 触发路径 | ① IPC：`desktop_ipc("trae:monitor:enable")` → `status::handle`（`status.rs:1072-1086`）→ `trae::scan`（`trae.rs:126-134`）→ `merge_official_titles` / `refresh_cipher_events` → `trae_cipher::read_session_titles` / `read_latest_messages` → `walk`/`collect_rightmost`；② `trae:events:clear` / `trae:sessions:delete`（`status.rs:1144`）同样调用 `trae::scan`；③ 无需 IPC：`status.rs:270` 的 5 秒监控线程在 `trae::enabled` 时自动扫描 |
| 后果 | **栈溢出不可 unwind → 进程直接 abort**（不是线程死亡，是整个 eIsland 退出）。`read_session_titles`/`read_latest_messages` 的 `Option` 返回值只能处理「结构错误」，无法处理「结构成环」 |
| 严重度 | **高** |
| 标记 | **确定缺陷** |
| 修复建议 | 引入 `HashSet<u32>` 记录已访问页号，命中即返回 `None`；同时给递归加显式深度上限（如 64） |

### H2 — `number()` 的 `clamp(min, max)` 在 `min > max` 时 panic

| 项 | 内容 |
|----|------|
| 位置 | `features/agent/tools.rs:36-38`（`number`）、`274-289`（`file.read.lines`） |
| 代码 | `fn number(value: &Value, key: &str, fallback: u64, min: u64, max: u64) -> u64 { value[key].as_u64().unwrap_or(fallback).clamp(min, max) }`；调用处 `let start = number(args, "startLine", 1, 1, u64::MAX) as usize; let end = number(args, "endLine", start as u64 + 199, start as u64, start as u64 + 1999) as usize;` |
| 触发条件 | 前端传 `startLine` ≥ `u64::MAX - 1998`（如 `18446744073709551615`）。`start as u64 + 199` 在 debug 下**溢出 panic**；release 下 `start as u64 + 1999` 回绕为小值，`min (= start) > max` → `clamp` 内部断言 `min <= max` **panic**。两种构建均会 panic |
| 触发路径 | `desktop_ipc("agent:local-tool:execute", [{requestId:"x", tool:"file.read.lines", arguments:{path:"<workspace 内任意文件>", startLine:18446744073709551615}, workspaces:[...]}])` → `features/agent/mod.rs::handle:140` → `local_tool` → `tools::execute` → `tools.rs:151` `spawn_blocking(files)` → `number()` → panic |
| 后果 | panic 发生在 tokio blocking 池线程，被 `tools.rs:154-155` 的 `.await.map_err(|e| e.to_string())?` 捕获为 `JoinError` → 转成 `failure(...)` JSON 返回。**不会崩溃进程**，但：① 控制台输出完整 panic backtrace；② 违反「错误用 `Result` 表达」的协议；③ `local_tool` 的 `EXECUTIONS` 缓存条目已写入，`requestId` 后续重试会拿到同一失败结果 |
| 严重度 | **中** |
| 标记 | **确定缺陷** |
| 修复建议 | `number()` 改为 `if min > max { return max }` 或用 `saturating_add`；`file.read.lines` 的 `start` 应先 `min(lines.len())` 再算 `end` |

### H3 — 磁盘温度解析短包越界

| 项 | 内容 |
|----|------|
| 位置 | `infrastructure/platform/telemetry/windows.rs:274-291` |
| 代码 | `const HEADER: usize = offset_of!(STORAGE_TEMPERATURE_DATA_DESCRIPTOR, TemperatureInfo); if bytes.len() < HEADER { return Vec::new(); } let size = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize; let count = u16::from_le_bytes(bytes[12..14].try_into().unwrap()) as usize;` |
| 触发条件 | `HEADER` = 8（`Version`(4) + `Size`(4)），但 `bytes[12..14]` 需要 ≥ 14 字节。当 `DeviceIoControl(IOCTL_STORAGE_QUERY_PROPERTY)` 返回成功且 `received` ∈ [8, 13] 时越界。NVMe/SATA 驱动在部分固件/RAID 控制器下确实会返回短描述符 |
| 触发路径 | 性能面板打开 → `features/system/performance.rs::sample()` → `spawn_blocking(collect)` → `telemetry::temperatures()`（`windows.rs:301-311`）→ `disk_temperatures` → `read_disk_sensors`（`244-272`）→ `parse_disk_sensors` → panic |
| 后果 | blocking 池线程 panic → `JoinError` → `collect` 结果被丢弃，`performance.rs` 的 `if let Ok(metrics)` 不匹配，`RUNNING` 正常复位。**进程不崩溃**，但性能面板的磁盘温度永久不可用，且每次轮询都会重复 panic |
| 严重度 | **中** |
| 标记 | **确定缺陷** |
| 修复建议 | 把长度校验从 `bytes.len() < HEADER` 改为 `bytes.len() < 14`（或 `HEADER + 6`），或改用 `bytes.get(12..14)` |

### H4 — Claude Code 状态快照 `session["events"]` 无校验

| 项 | 内容 |
|----|------|
| 位置 | `features/agent/status.rs:659-686`（`push_event`） |
| 代码 | `let session = &mut sessions[index]; session["phase"] = json!(phase(&event)); … let events = session["events"].as_array_mut().unwrap();` |
| 触发条件 | store 键 `claude-code-status` 中某个 `sessions[i]` 的 `events` 字段不是数组（或 `sessions[i]` 本身不是 object）。与 663/670 行不同——那两处有 `is_array()` 兜底，**681 行没有任何校验** |
| 触发路径 | ① `desktop_ipc("store:write", ["claude-code-status", {"sessions":[{"id":"x","events":null}], …}])`；② 任意 Claude Code hook 事件 POST 到 `http://127.0.0.1:17861/claude-code/hook` → `status.rs:326` 每连接线程 → `receive` → `push_event` → panic |
| 后果 | hook 接收线程（`std::thread::spawn`）panic → **线程静默死亡**，`HookPermit` 的 `Drop` 归还连接槽位，进程不受影响。但该次 hook 事件丢失；若 store 持续被污染，所有后续 hook 事件全部失败，Agent 状态永久停止更新 |
| 严重度 | **中** |
| 标记 | **确定缺陷** |
| 修复建议 | 在 672 行前加 `if !session["events"].is_array() { session["events"] = json!([]); }`，并对 `session.is_object()` 做同样兜底 |

### H5 — 音频解密 key 的 char boundary 切片

| 项 | 内容 |
|----|------|
| 位置 | `features/music/decrypt.rs:86-100` |
| 代码 | `let key = if auth.bytes().all(|c| c.is_ascii_hexdigit()) { auth.to_owned() } else { spade(auth) }; if key.len() != 32 { return Err(...) } let key = (0..16).map(|index| u8::from_str_radix(&key[index*2..index*2+2], 16)…)` |
| 触发条件 | `auth` 非纯 hex → 走 `spade()`（`decrypt.rs:46-85`），其返回值来自 `String::from_utf8_lossy`，非法 UTF-8 字节被替换为 U+FFFD（3 字节）。只要 32 字节的 key 中含至少一个多字节字符且其起始偏移为奇数/非偶数边界，`&key[i*2..i*2+2]` 即落在字符中间 → `byte index N is not a char boundary` panic |
| 触发路径 | `music:*` 播放请求 → `audio.rs::register(source, key)`（key 来自 qishui API 的网络响应）→ 本地音频代理 `GET /{secret}/audio/{token}` → `audio.rs::serve`（每请求 `std::thread::spawn`，`audio.rs:123`）→ `cache`（`audio.rs:418-483`）→ `decrypt::decrypt` → panic |
| 后果 | 请求线程 panic → 线程死亡，且 `audio.rs:125` 的 `active.fetch_sub(1, …)` **不会执行** → `active` 计数器泄漏。累积 16 次后，`audio.rs:115-118` 的 `active.fetch_add(1) >= 16` 恒成立，**音乐播放服务永久返回 `503 Busy`** |
| 严重度 | **中**（功能性永久拒绝服务） |
| 标记 | **确定缺陷** |
| 修复建议 | 校验改为 `key.len() == 32 && key.is_ascii()`；或直接对 `key.as_bytes()` 做 `chunks_exact(2)` |

### H6 — Mutex 毒化连锁（全局性）

| 项 | 内容 |
|----|------|
| 位置 | 全项目 216 处 `.lock()/.read()/.write().unwrap()`，分布在 40 个文件 |
| 代码 | `features/windowing/layout.rs:143`：`let mut state = state.inner.lock().unwrap(); … let (width, height) = geometry::state_size(&state.mode, state.scale, &state.shape).unwrap();`（同样见 `:201`、`:388`） |
| 触发条件 | 任一持锁区间内发生 panic（显式 `unwrap`、数组越界、算术溢出）。Rust 标准库 `Mutex` 在持锁线程 panic 时会**毒化（poison）**该锁；此后所有 `.lock().unwrap()` 立即连锁 panic |
| 现状评估 | `state.mode` 仅在 `layout.rs:447` 经 `geometry::state_size(...).ok_or("Invalid island state")?` 校验后写入（`state_size` 对未知 mode 返回 `None`，见 `shared/geometry.rs:50-59`）；`state.shape` 只影响尺寸分支（未知值走 `_ =>`），不会使 `state_size` 返回 `None`。因此**当前不可触发** |
| 潜在风险 | 一旦未来新增写 `mode` 的路径且漏掉校验，panic 发生在持有 `Desktop.inner` 期间 → 该锁毒化 → `layout.rs` 15 处、`visibility.rs` 9 处、`shortcuts.rs` 6 处等全部连锁 panic，**窗口系统全面瘫痪且无法自愈**（进程不退出，但所有窗口操作失败） |
| 严重度 | 低（当前）/ 高（一旦触发） |
| 标记 | **建议改进** |
| 修复建议 | ① `state_size` 的三处调用改用 `ok_or(...)`；② 统一提供 `lock_or_recover()` 辅助函数（`lock().unwrap_or_else(PoisonError::into_inner)`） |

### H7 — `read_raw_page` 页号 0 减法下溢

| 项 | 内容 |
|----|------|
| 位置 | `features/agent/trae_cipher.rs:114-119` |
| 代码 | `fn read_raw_page(file: &mut File, no: u32) -> Option<[u8; PAGE_SIZE]> { file.seek(SeekFrom::Start((no as u64 - 1) * PAGE_SIZE as u64)).ok()?; … }` |
| 触发条件 | B-tree 子页指针为 0（`walk` 的 `children` 与 `collect_rightmost` 的 `right`/`child` 均来自 `u32::from_be_bytes(page[off..off+4])`，无 `!= 0` 校验） |
| 触发路径 | 同 H1 |
| 后果 | debug 构建：减法溢出 panic（`attempt to subtract with overflow`）；release 构建：回绕为 `u64::MAX * 4096` → `seek` 失败 → 返回 `None`（安全） |
| 严重度 | 中（debug）/ 低（release） |
| 标记 | **确定缺陷** |
| 修复建议 | `if no == 0 { return None; }` |

### H8 — 下载任务持久化数据 `unwrap`

| 项 | 内容 |
|----|------|
| 位置 | `features/downloads/mod.rs:354`、`:449`、`:469`、`:503-505` |
| 代码 | `let snapshot = state.jobs.lock().unwrap()[&id].snapshot.clone();`（354）；`end.unwrap()`（449/469）；`job.snapshot["_parts"].as_array().unwrap()`（503-505） |
| 触发条件 | ① 354：HashMap 索引，若 job 已被 `download:remove` 移除即 panic。当前 `download:remove` 仅在 `!job.active` 时移除，而 `create`/`resume` 在 `launch` 前已置 `active = true`，**被 active 标志保护**。② 449/469：`if ranged { … end.unwrap() }`，但 `_range` 与 `part["end"]` 的一致性无校验，持久化的 `download-tasks` 可被前端 `store:write` 改写为缺失 `end`。③ 503-505：resume 路径有 `is_array()` 校验（`downloads/mod.rs:167-171`），create 路径固定为数组 |
| 触发路径 | `desktop_ipc("store:write", ["download-tasks", [{…"_parts":[{"start":0}]}]])` → `desktop_ipc("download:resume", ["<id>"])` → `launch` → panic |
| 后果 | 后台下载任务线程内 panic → 任务中断，下载状态卡在 `downloading` |
| 严重度 | 中 |
| 标记 | **疑似缺陷**（354 为防御性不足；449/469 为真实可达） |
| 修复建议 | 354 改用 `jobs.get(&id)`；449/469 改用 `part["end"].as_u64().ok_or("Invalid part")?` |

### H9 — 窗口子类化 `transmute` 未校验 0 返回值

| 项 | 内容 |
|----|------|
| 位置 | `infrastructure/platform/window.rs:292` |
| 代码 | `std::mem::transmute::<isize, WNDPROC>(original)`（`original` 来自 `SetWindowLongPtrW(GWLP_WNDPROC, …)` 的返回值） |
| 触发条件 | `SetWindowLongPtrW` 失败返回 0，或原 WNDPROC 恰为 0（极罕见）。此时 transmute 得到 null 函数指针，后续 `CallWindowProcW(original, …)` 调用 null → 未定义行为/进程崩溃 |
| 触发路径 | 窗口创建/子类化路径（`features/windowing/creation.rs`），非 IPC 直接可控 |
| 严重度 | 中 |
| 标记 | **疑似缺陷** |
| 修复建议 | transmute 前判断 `original != 0`，为 0 时直接 `DefWindowProcW` 转发 |

---

## 3. 中低危清单

<details>
<summary>3.1 有前置校验、当前不可触发的 unwrap（建议改进，优先级低）</summary>

| 位置 | 代码 | 前置保护 | 标记 |
|------|------|----------|------|
| `features/agent/status.rs:663` | `snapshot["events"].as_array_mut().unwrap()` | 660 行 `is_array()` 兜底 | 建议改进 |
| `features/agent/status.rs:670` | `snapshot["sessions"].as_array_mut().unwrap()` | 667 行 `is_array()` 兜底 | 建议改进 |
| `features/agent/status.rs:793` | `&wire[offset..offset + length]` | 789 行 `while wire.len() - offset < length`；`length` ≤ 2MiB 无溢出 | 确定安全 |
| `features/agent/status.rs:831-832` | `Header::from_bytes("Content-Type", "application/json").unwrap()` | 常量字符串 | 确定安全 |
| `features/agent/status.rs:883`、`:1047` | `path.parent().unwrap()` | 路径由 `store_dir.join("cli-details").join(…)` 构造，parent 恒存在 | 确定安全 |
| `features/agent/status.rs:1006` | `config["hooks"].as_object_mut().unwrap()` | 1003 行 `if !config["hooks"].is_object() { … = json!({}) }` | 确定安全 |
| `features/agent/status.rs:1045` | `config.as_object_mut().unwrap()` | 1000 行 `is_object()` 校验 | 确定安全 |
| `features/agent/status.rs:1308`、`:1313` | `bytes[length]` / `&bytes[..length]` | 前置 `length < bytes.len()` | 确定安全 |
| `features/agent/codex_hooks.rs:181`、`:489` | `details.parent().unwrap()` | 同上 | 确定安全 |
| `features/agent/codex_hooks.rs:497` | `event["detailItems"].as_array_mut().unwrap()` | event 由 `payload_event` 构造，`detailItems` 恒为数组 | 确定安全 |
| `features/agent/chat.rs:435` | `let call = parsed.unwrap();` | 前置 `parsed.as_ref().is_some_and(…)` | 确定安全 |
| `features/agent/trae.rs:156` | `name.as_bytes()[8]` | 前置 `name.len() == 15` | 确定安全 |
| `features/agent/trae.rs:293`、`:304`、`:358` | `&text[start..=index]` / `&digest[..8]` / `&line[start..]` | `index` 来自 `find`；`digest` 为 32 字节 SHA-256 | 确定安全 |
| `features/agent/usage.rs:82` | `&buffer[..retained]` | `retained = consumed.min(...)` | 确定安全 |
| `features/agent/system_tools.rs:376` | `&path[short.len() + 2..]` | 前置 `path.to_uppercase().starts_with(&format!("{short}:\\"))`，`short` 仅 "HKCU"/"HKLM"（ASCII） | 建议改进（字符边界隐患） |
| `features/agent/trae_cipher.rs:29`（`v.try_into().unwrap()`） | — | 由 `bytes.get(offset..offset+4)` 保证长度 | 确定安全 |
| `features/music/audio.rs:478` | `entries.get_mut(token).unwrap()` | 453 行同一锁守卫内 `contains_key(token)` | 建议改进（脆弱） |
| `features/music/audio.rs:168` | `min_by_key(…).unwrap()` | 前置 `while entries.len() >= 32` | 确定安全 |
| `features/music/auth.rs:185` | `&trace_id[..16]` | trace_id 为 16 字节 hex（32 ASCII 字符） | 确定安全 |
| `features/music/business.rs:105` | `value[7..]` | 前置 `lower.starts_with("bearer ")`（ASCII） | 确定安全 |
| `features/files/mod.rs:369` | `&key[..24]` | key 为 SHA-256 hex（64 ASCII 字符） | 确定安全 |
| `features/capture/mod.rs:270` | `shots.pop().unwrap().1` | 前置 `matches!(shots.as_slice(), [(_, image)] if …)` | 确定安全 |
| `features/system/performance.rs:56` | `current.unwrap().1` | 前置 `current.as_ref().is_some_and(…)` | 确定安全 |
| `infrastructure/hashing.rs:64` | `&buffer[..count]` | `count` 来自 `file.read(&mut buffer)`，标准库契约保证 ≤ `buffer.len()` | 确定安全 |
| `infrastructure/child_process.rs:125`、`:127` | `&bytes[2..]` / `pair[0]` | 前置 `starts_with(&[255,254])`；`as_chunks::<2>()` | 确定安全 |

</details>

<details>
<summary>3.2 已逐行核对确认安全的切片 / 算术</summary>

| 位置 | 代码 | 保护 |
|------|------|------|
| `features/music/decrypt.rs:111`、`:112`、`:136` | `&bytes[stsz.0+8..stsz.1]` 等 | `find()` 保证 `size >= 8` 且 `position+size <= end <= bytes.len()` |
| `features/music/decrypt.rs:132` | `mdat.1 - mdat.0 - 8` | `find()` 保证 `size >= 8`，无下溢 |
| `features/music/decrypt.rs:165`、`:166`、`:169` | `&vectors[8+i*8..16+i*8]` / `output[write..write+size]` | 118-122 行校验 `count <= (len-8)/8`；`total <= mdat.1-mdat.0-8` 逐项累加校验 |
| `features/music/decrypt.rs:174`、`:178` | `output[stsd.0..stsd.1]` | `stsd.1 <= bytes.len() == output.len()` |
| `infrastructure/http.rs:150-185`（`byte_range`） | `length - 1`、`number(end)?.min(length - 1)` | 155 行 `length == 0` 已 `Err`；181 行 `if start > end || start >= length { Err }` |
| `features/agent/trae_cipher.rs:308-338`（`cell_payload`） | `page[pos..pos+k]` / `overflow[4..4+take]` | 317、324 行边界校验；`take = min(remaining, USABLE-4)`，page 长度恒 4016 |
| `features/agent/trae_cipher.rs:342-367`（`leaf_cells`） | `page[slot]`、`page[slot+1]` | `slot + 1 >= page.len()` 提前返回 |
| `features/agent/trae_cipher.rs:139-186`（`serial_len`/`serial_value`） | `sizes[(serial-1) as usize]`、`&data[..n]` | `serial ∈ 1..=6` → index 0..=5；`data.len() < n` 提前返回 |
| `features/agent/trae_cipher.rs:189-210`（`parse_record`） | `payload[body..body+len]` | `body + len > payload.len()` 提前返回 |
| `features/agent/trae_cipher.rs:255-282`（`load_wal`） | `data[off..off+4]`、`data[offset+24..offset+frame_size]` | `data.len() < 32` 提前返回；`offset + frame_size <= data.len()` 循环条件 |
| `features/agent/trae_cipher.rs:383`、`:420-421` | `page.get(header)` / `page[header+3]` | `header ∈ {0, 100}`，`decrypt_page` 返回长度恒 4016 |

</details>

<details>
<summary>3.3 启动期 / 进程退出路径</summary>

| 位置 | 代码 | 评估 |
|------|------|------|
| `app/mod.rs:78` | `.expect("Failed to initialize eIsland")` | 主线程 panic → 进程退出。**符合预期**（Tauri 初始化失败无法继续），标记「确定安全/合理」 |
| `features/agent/status.rs:1585` | `std::process::exit(1)` | 位于 `run_hook_cli()`，仅在进程以 `--eisland-codex-hook` 启动时执行（`app/mod.rs:35`，在 GUI 初始化之前）。**是独立子进程而非主进程**，标记「确定安全/合理」 |

</details>

---

## 4. unsafe 块清单与风险评估

### 4.1 分布（149 处，22 个文件）

| 文件 | 数量 | 主要用途 | 风险 |
|------|------|----------|------|
| `infrastructure/platform/window.rs` | 23 | Win32 窗口管理、`SetWindowLongPtrW` 子类化、`WINDOWPOS` 解析 | **高** |
| `infrastructure/platform/window/drag.rs` | 17 | 拖动消息处理、裸指针回调参数 | **高** |
| `features/system/mod.rs` | 19 | 图标/位图处理、`ptr::write_bytes`、`from_raw_parts` | 中 |
| `infrastructure/platform/telemetry/windows.rs` | 13 | `DeviceIoControl`、ACPI/WMI 缓冲区 | 中 |
| `features/im_notify/mod.rs` | 13 | `EnumWindows` 回调、`GetWindowTextW`、`QueryFullProcessImageNameW` | 中 |
| `features/system/performance.rs` | 10 | PDH 计数器缓冲区 `from_raw_parts` | 中 |
| `infrastructure/platform/screenshot/windows.rs` | 9 | `CreateDIBSection`、`BitBlt`、`from_raw_parts` | 中 |
| `infrastructure/platform/brightness/windows.rs` | 8 | `EnumDisplayMonitors` 回调 | 中 |
| `infrastructure/child_process.rs` | 7 | 管道/句柄处理 | 低 |
| `features/system/icon_tests.rs` | 7 | **测试代码** | — |
| `infrastructure/platform/volume.rs` | 4 | COM 音频端点 | 低 |
| `infrastructure/platform/wmi.rs` | 4 | WMI COM 调用 | 低 |
| `infrastructure/platform/fullscreen/windows.rs` | 3 | `EnumWindows` 回调 `&mut *(parameter as *mut Search)` | 中 |
| `infrastructure/platform/fullscreen/windows/tests.rs` | 2 | **测试代码** | — |
| `infrastructure/platform/mod.rs` | 2 | 平台初始化 | 低 |
| `features/capture/tools.rs` | 2 | OCR / 图像处理 | 低 |
| `app/lifecycle.rs`、`commands/debug.rs`、`features/agent/system_tools.rs`、`features/media/video.rs`、`features/runtime/mod.rs`、`features/wallpaper/mod.rs` | 各 1 | 零散 | 低 |

### 4.2 重点 unsafe 风险点

| # | 位置 | 代码 | 前置条件校验 | 风险评估 | 标记 |
|---|------|------|--------------|----------|------|
| U1 | `infrastructure/platform/window.rs:292` | `std::mem::transmute::<isize, WNDPROC>(original)` | **无** `original != 0` 校验 | null 函数指针 → UB | **疑似缺陷**（同 H9） |
| U2 | `infrastructure/platform/window.rs:164` | `&mut *(l as *mut WINDOWPOS)` | `l != 0` + `IsWindow` 校验 | 校验充分，但依赖 Win32 消息语义 | 建议改进 |
| U3 | `infrastructure/platform/fullscreen/windows.rs:111` | `&mut *(parameter as *mut Search)` | `EnumWindows` 回调，参数由系统保证 | 标准模式，风险低 | 建议改进 |
| U4 | `infrastructure/platform/brightness/windows.rs:148` | `&mut *(data as *mut Vec<HMONITOR>)` | `EnumDisplayMonitors` 回调 | 标准模式，风险低 | 建议改进 |
| U5 | `features/im_notify/mod.rs:405` | `&mut *(lparam as *mut Ctx)` | `EnumWindows` 回调 | 标准模式，风险低 | 建议改进 |
| U6 | `features/system/performance.rs:243` | `std::slice::from_raw_parts(item.szName, length)` | 已做范围与 2 字节对齐校验 | 校验较完整；建议补充 `length` 上界断言 | 建议改进 |
| U7 | `infrastructure/platform/screenshot/windows.rs:148` | `std::slice::from_raw_parts(bits.cast::<u8>(), pixels as usize * 4)` | 121 行校验 `bits` 非 null；`pixels` = `width*height`，GDI `CreateDIBSection` 保证缓冲区大小 | 依赖 GDI 契约；建议显式 `debug_assert!(pixels*4 <= allocated)` | 建议改进 |
| U8 | `features/system/mod.rs:363` | `std::ptr::write_bytes(bits, 0, ICON_SIZE*ICON_SIZE*4)` | `ICON_SIZE` 为编译期常量 | 低风险 | 建议改进 |
| U9 | `features/im_notify/mod.rs:409`、`:484` | `GetWindowTextW` / `QueryFullProcessImageNameW` 后 `&buf[..len as usize]` | `len` 由 API 返回并保证 ≤ 缓冲区长度 | 建议显式 `min(len, buf.len())` | 建议改进 |
| U10 | `infrastructure/platform/telemetry/windows.rs:256-267` | `DeviceIoControl(…, output.as_mut_ptr(), output.len() as u32, &mut received, …)` | `received` 由内核写入；调用方 `output.get(..received as usize)` 二次校验 | 二次校验存在，**但下游 `parse_disk_sensors` 长度校验不足**（见 H3） | 确定缺陷（H3） |

---

## 5. 线程与 panic 传播分析

### 5.1 编译配置

| 配置项 | 值 | 依据 |
|--------|-----|------|
| `panic` 策略 | **`unwind`（默认）** | `src-tauri/Cargo.toml` 无任何 `[profile]` 段 |
| `overflow-checks` | debug: `true`（默认）；release: `false`（默认） | 同上 |
| `panic = "abort"` | **未配置** | 同上 |
| `catch_unwind` | **全项目 0 处** | 检索 `catch_unwind` 无匹配 |
| `panic::set_hook` / `take_hook` | **全项目 0 处** | 检索 `set_hook|take_hook|panic::` 无匹配 |
| `std::process::abort` | **0 处** | — |
| `std::process::exit` | 1 处（`status.rs:1585`，hook CLI 子进程） | — |

**结论：项目没有任何 panic 兜底机制。** panic 信息只会走 Rust 默认 hook 输出到 stderr，不会写入日志文件，也不会上报前端。

### 5.2 各线程类型的 panic 后果

| 线程类型 | 代表位置 | panic 后果 | 严重度 |
|----------|----------|------------|--------|
| **tokio worker**（`tauri::async_runtime::spawn`） | `agent/mod.rs:220,295`、`system/performance.rs:60`、`downloads/mod.rs`、`mail/mod.rs` 等 | tokio 运行时捕获 panic，该 task 被丢弃并打印 backtrace，**其余 task 与进程继续运行**。`JoinHandle` 返回 `Err` | 低 |
| **tokio blocking 池**（`spawn_blocking`） | `agent/tools.rs:151`、`agent/usage.rs:261`、`capture/mod.rs:119,159`、`capture/tools.rs:359`、`downloads/mod.rs:374`、`extensions/mod.rs:236`、`mail/mod.rs:544`、`system_tools.rs:155` | panic 被 tokio 捕获 → `.await` 返回 `JoinError` → 现有代码均用 `.map_err(|e| e.to_string())?` 转成 `Result` 错误。**进程不崩溃** | 低（H2/H3 属此类） |
| **`std::thread::spawn` 裸线程** | `agent/status.rs:270`（5 秒监控）、`:300`（hook 监听）、`:326`（每连接）、`im_notify/mod.rs:92,95,98`、`platform/smtc.rs:305`、`music/audio.rs:104,123`、`media/mod.rs:181,552,570`、`media/video.rs:78`、`music/network.rs:95`、`windowing/auto_hide.rs:128`、`assets.rs:63` | **线程静默死亡**：① 进程继续运行；② 无日志（无 panic hook 落盘）；③ 该线程负责的功能**永久失效且无法自愈**（无重启逻辑）。例如：监控线程死 → agent 状态不再更新；hook 监听线程死 → 所有 Claude/Codex hook 投递失败；`music-http` 每请求线程死 → `active` 计数器泄漏（见 H5） | **中**（功能性永久失效） |
| **栈溢出** | `agent/trae_cipher.rs` 的 `walk`/`collect_rightmost`（H1） | 栈溢出**不可 unwind**，运行时直接 abort → **整个进程崩溃** | **高** |
| **主线程 / IPC 命令线程** | `commands/desktop.rs::desktop_ipc`（async command，在 tokio 上执行） | 同 tokio worker，panic 不崩溃进程。但若 panic 发生在持锁期间 → Mutex 毒化 → 连锁 panic（H6） | 中 |
| **启动期主线程** | `app/mod.rs:78` `.expect("Failed to initialize eIsland")` | 进程退出（符合预期） | — |

### 5.3 Mutex 毒化连锁分析

Rust 标准库 `Mutex` 在持锁线程 panic 时会标记 poisoned。全项目 **216 处 `.lock()/.read()/.write().unwrap()` 全部使用 `unwrap()`**，一旦某个锁被毒化：

- `Desktop.inner`（窗口状态）→ `layout.rs` 15 处、`visibility.rs` 9 处、`shortcuts.rs` 6 处、`creation.rs` 2 处、`actions.rs` 2 处、`effects.rs` 2 处、`tray.rs` 5 处、`auto_hide.rs` 4 处连锁 panic → **窗口系统全面瘫痪**
- `Desktop.store`（持久化）→ `store.rs` 6 处、`downloads` 12 处、`status.rs` 10 处、`trae.rs` 13 处、`media/mod.rs` 24 处等连锁 panic → **所有持久化读写失败**
- `codex_hooks::LOG_VIEW`、`PERMISSIONS`、`CLAUDE_EVENTS`、`LOGS`、`CHATS`、`EXECUTIONS`、`CACHE`（性能）、`LocalServer.entries`/`replies`/`loading` 同理

**标记：建议改进。** 建议统一替换为 `lock().unwrap_or_else(PoisonError::into_inner)`（对状态类数据可接受「带毒继续」），或在关键路径使用 `parking_lot`（无毒化语义）。

---

## 6. 错误处理一致性

### 6.1 错误协议

```rust
// shared/error.rs
pub type Result<T> = std::result::Result<T, String>;
```

IPC 边界统一用 `Result<Value>`，前端收到的是 `{ok:false, message:"..."}` 或命令 reject。

### 6.2 一致性评估

**一致的部分（正确）**：
- IPC 入口 `desktop_ipc` 返回 `Result<Value>`，未知 channel 返回 `Err(format!("Unknown native desktop operation: {channel}"))`
- 外部输入校验普遍使用 `ok_or` / `map_err(|e| e.to_string())?`：`downloads/mod.rs`（URL scheme、id 缺失）、`agent/tools.rs`（`checked_path` 工作区约束、`normalized`）、`infrastructure/storage/store.rs`（key 校验）、`features/files/mod.rs`
- 网络/文件 IO 错误统一 `map_err(|e| e.to_string())?`
- 大部分 `serde_json` 取值使用 `unwrap_or` / `unwrap_or_default` / `as_str().unwrap_or("")` 等**不 panic 的默认值**

**不一致的部分（panic 绕过 Result）**：

| 类别 | 位置示例 | 应有写法 |
|------|----------|----------|
| `Option::unwrap()` 表达业务错误 | `status.rs:681`、`downloads/mod.rs:449,469,503`、`music/audio.rs:478` | `ok_or("...")?` / `is_array()` 兜底 |
| `geometry::state_size(...).unwrap()` | `layout.rs:143,201,388` | `ok_or("Invalid island state")?`（447 行已是正确写法） |
| `HashMap` 索引 | `downloads/mod.rs:354` | `jobs.get(&id).ok_or(...)?` |
| `clamp(min, max)` | `agent/tools.rs:37` | 先校验 `min <= max` |
| 字符串切片 | `music/decrypt.rs:97`、`agent/system_tools.rs:376` | `is_char_boundary` 校验或改用 `as_bytes()` |
| 数组索引 | `telemetry/windows.rs:281` | `bytes.get(12..14)` |
| 算术溢出 | `trae_cipher.rs:115`、`tools.rs:281,283` | `checked_sub` / `saturating_add` |

**标记：建议改进。** 建议制定规范：凡输入来源为「IPC args / store 持久化数据 / 网络响应 / 文件内容 / 系统 API 返回值」的路径，**一律不得使用 `unwrap()` / 索引 / 裸算术**，必须走 `Result` 或 `Option` + 显式兜底。

---

## 7. 结论与修复优先级

| 优先级 | 编号 | 问题 | 建议动作 |
|--------|------|------|----------|
| P0 | H1 | Trae B-tree 环形页指针无限递归 → 进程 abort | 加 `HashSet<u32>` visited + 递归深度上限 |
| P0 | H6 | 216 处 `.lock().unwrap()` 毒化连锁 | 统一 `unwrap_or_else(PoisonError::into_inner)` 或换 `parking_lot` |
| P1 | H2 | `number()` 的 `clamp` panic（debug + release 均触发） | 改 `saturating_add` + `min > max` 保护 |
| P1 | H3 | 磁盘温度 `bytes[12..14]` 短包越界 | 长度校验改为 14，或改用 `.get()` |
| P1 | H4 | `session["events"]` 无校验 | 加 `is_array()` / `is_object()` 兜底 |
| P1 | H5 | 音频 key 非 char boundary + `active` 计数器泄漏 | 校验 `key.is_ascii()`；`active` 改用 RAII guard |
| P2 | H7 | `read_raw_page` 页号 0 下溢 | `if no == 0 { return None }` |
| P2 | H8 | 下载 `_parts` 持久化数据 unwrap | 改 `ok_or(...)?` |
| P2 | H9 / U1 | 子类化 `transmute` 未校验 0 | 加 `original != 0` 判断 |
| P3 | 3.1 节全部 | 有前置保护但脆弱的 unwrap | 逐步改 `Result` |
| P3 | U2~U9 | unsafe 块前置条件 | 补充 `debug_assert!` |

---

## 8. 审计方法与覆盖度说明

- **已逐行核对上下文的文件**：`commands/{desktop,services,storage,window,window_settings,input,capture,debug,lifecycle,tray}.rs`、`app/{mod,setup,services,lifecycle}.rs`、`state/mod.rs`、`shared/{error,geometry}.rs`、`features/agent/{mod,status,codex_hooks,tools,system_tools,trae,trae_cipher,usage,chat,dsh}.rs`、`features/{downloads,music/*,files,mail,capture/*,windowing/*,system/*,wallpaper,im_notify,media,video,runtime,images,extensions,updater,settings}.rs`、`infrastructure/{http,assets,archive,storage/*,child_process,hashing,platform/*}.rs`
- **未逐行核对**：纯测试模块（`features/updater/tests.rs`、`features/system/icon_tests.rs`、`features/wallpaper/extraction.rs` 测试段、`infrastructure/platform/fullscreen/windows/tests.rs`）——不影响生产结论
- **审计副产物**：`src-tauri/panic-audit-unwraps.txt`（非测试、非锁 unwrap 清单，审计完成后已删除）
- **本次审计未执行构建或运行**，所有结论基于静态代码研读；`Cargo.toml` 的 profile 缺失与 `catch_unwind` 缺失均经全量检索确认
