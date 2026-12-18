# eIsland Windows 平台行为静态走查报告

- 审计对象：`d:\elsland\eIsland`（Tauri 2.12.5 / tao 0.37.2 / wry 0.57.1 / Rust）
- 审计方式：**纯静态代码走查，未实际运行程序、未执行任何破坏性操作、未修改任何业务代码**
- 依赖版本依据：`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`，并交叉阅读了本机 cargo registry 中 `tauri-plugin-single-instance-2.5.5`、`tauri-plugin-updater-2.14.1`、`auto-launch-0.6.0`、`xcap-0.9.8`、`tauri-2.12.5` 的实际源码
- 报告时间：2026-12-14

## 结论标记约定

| 标记 | 含义 |
| --- | --- |
| ✅ 已验证有处理代码 | 代码中存在明确实现，逻辑可从源码确认 |
| ❌ 代码中未见处理 | 全仓检索未找到对应实现 |
| ⚠️ 静态分析结论，未实际运行 | 依赖第三方库行为或运行时环境推导，需手测确认 |

---

## 1. 窗口几何与 DPI

### 1.1 尺寸计算与取整方式

**结论：尺寸 = 基础 CSS 尺寸 × `island-scale`（整数 50–150）后 `round()`（四舍五入，half away from zero）；`backing` 宽度路径存在未取整分支。**

代码依据 `src-tauri/src/shared/geometry.rs:50-70`：

```rust
pub fn state_size(mode: &str, scale: f64, shape: &str) -> Option<(f64, f64)> {
    let (width, height) = match mode {
        "collapse" => (260., 42.),
        "expand" | "expand-lyrics-translation" => (500., 60.),
        ...
    };
    Some((
        (width * scale / 100.0).round(),
        (height * scale / 100.0).round(),
    ))
}
```

- `scale` 由 `src-tauri/src/state/mod.rs:91-98` 的 `normalize_scale` 强制 `round().clamp(50., 150.)`，**只会是整数**，不存在小数缩放。
- 取整为四舍五入，非截断。`42 * 125 / 100 = 52.5 → 53`（单元测试 `geometry.rs:110` 断言 `Some((325., 53.))`）。此时 WebView 侧 `set_zoom(1.25)` 渲染高度为 52.5 CSS px，窗口逻辑高度为 53，**存在 0.5 逻辑像素的固有差**，在 150% DPI 下约 0.75 物理像素。
- 圆角约定：前端 `src/renderer/styles/shell/shell.css:64/80/89/95/112` 定义 `--shell-pill-radius`（21/30/22/21/34px），并有显式注释「圆角半径不得超过半高，否则 clip-path 胶囊轮廓两端会画成斜切缺角」（`shell.css:85`）。非胶囊（notch）形态统一 `border-radius: 0 0 22px 22px`（`shell.css:37/173/374` 等），即只有底部圆角、顶部贴屏幕边缘。**✅ 已验证有处理代码**：胶囊形态半径 ≤ 半高，notch 形态为底部 22px 圆角。
- ⚠️ 静态分析结论：`shell.css:112` 的 `expanded/maxExpand` 等状态半径为 34px，而对应窗口高度为 150（`expand-full`）/400（`expand-settings`），半径远小于半高，**不违反约定**；但 `shape-pill.hover` 半径 30px 对应高度 60px（半高 30），刚好等于半高，属临界值，缩放取整后若高度被 round 到 59 则半径会超过半高 0.5px。

### 1.2 backing 宽度未取整（确定缺陷）

**结论：`backing_rect` 只对 x 取整，不对 width 取整；`setup.rs` 直接写入未取整的 backing 宽度。**

`src-tauri/src/shared/geometry.rs:73-80`：

```rust
pub fn backing_rect(target: Rect, backing_width: f64) -> Rect {
    let width = backing_width.max(target.width);
    Rect {
        x: (target.x - (width - target.width) / 2.0).round(),
        width,                      // ← 未 round
        ..target
    }
}
```

`src-tauri/src/app/setup.rs:51-56`：

```rust
windowing::create(app.handle(), "main")?;
windowing::reposition(app.handle())?;
let scale = app.state::<Desktop>().inner.lock().unwrap().scale;
app.state::<Desktop>().inner.lock().unwrap().backing.width = 860. * scale / 100.;  // ← 未 round
windowing::reposition(app.handle())?;
```

`860 * scale / 100` 仅当 scale 是 5 的倍数时为整数。scale=101 → 868.6，scale=103 → 885.8，scale=107 → 920.2。非整数 backing.width 会同时流入：

- `window.set_size(LogicalSize::new(backing.width, ...))`（`layout.rs:104`），由 tao 换算为物理像素时取整；
- `clip_at_scale` 的 `left = ((backing.width - visible.width) * factor / 2.).round()`（`infrastructure/platform/window.rs:84`）；
- 状态记录 `state.backing`（`layout.rs:123`），后续 `finish_shape` 用 `s.backing.x + (s.backing.width - width) / 2.`（`layout.rs:393`）与 `record_moved` 用 `s.backing.x + s.backing.width / 2.`（`layout.rs:165`）推算中心。

⚠️ 静态分析结论：上述三处取整规则不一致（窗口实际物理宽度 / 裁剪区右边界 / 状态中心），在 scale 非 5 倍数且 DPI 非 100% 时，可能出现岛左右被裁 1px 或露出 1px 透明边。**需手测确认**。

### 1.3 定位用逻辑像素还是物理像素

**结论：状态与裁剪计算用逻辑像素，实际窗口移动用物理像素；两套坐标系通过 `scale_factor` 互转，且混用了「目标显示器 DPI」与「窗口当前 DPI」。**

- `monitor_rect`（`layout.rs:53-62`）把 `monitor.work_area()`（tao 返回**物理像素**）除以**目标显示器**的 `scale_factor()`，得到逻辑像素工作区。
- `set_rect` / `apply_geometry` 用 `tauri::LogicalSize` / `LogicalPosition`（`layout.rs:82-89, 104-109`）。tao 在 Windows 上按**窗口当前所在显示器**的 DPI 把逻辑值换算成物理值。
- `clip_at_scale`（`platform/window.rs:74-100`）用 `window.scale_factor()`（窗口当前 DPI）换算裁剪区。
- `prepare_shape` 的动画起点用物理坐标（`outer_position()`），终点用 `s.center * monitor.scale_factor()`（目标显示器 DPI，`layout.rs:207-219`）。
- `record_moved`（`layout.rs:160-175`）用 `window.scale_factor()` 把物理位置换回逻辑。

⚠️ 静态分析结论（疑似缺陷）：当窗口当前所在显示器与 `target_monitor` 的缩放比例不同（例如岛在主屏 100%，用户把目标显示器切到 150% 的副屏；或岛被拖到另一块屏后再触发形态切换）时，`monitor_rect` 的逻辑坐标与 `LogicalSize/LogicalPosition` 的换算基准不一致，会产生尺寸、位置、裁剪区三者互相错位。125%/150%/200% 单屏场景下基准一致，**不会偏移**。

### 1.4 多显示器选择、负坐标、拓扑变化

- ✅ 目标显示器选择：`target_monitor`（`layout.rs:72-80`）按 `state.display` 匹配 `monitor_id`，找不到则回退 `primary_monitor()`。`monitor_id`（`layout.rs:64-70`）优先用显示器名称，缺失时退化为 `"x,y"` 物理坐标。
  - ⚠️ 注意：`state.display` 默认值是字符串 `"primary"`（`state/mod.rs:46-50`），而 `monitor_id` 永不返回 `"primary"`，因此默认配置下 `find` 必然落空并走 `primary_monitor()`。功能上等价于主屏，但 `window:island-display:set`（`commands/window_settings.rs:118-134`）允许显式写入 `"primary"`，语义一致，无缺陷。
  - ⚠️ 疑似缺陷：用户选择了具名显示器后，若 Windows 在插拔/驱动更新后更改了显示器名称，`target_monitor` 会静默回退到主屏，岛会「跳屏」而不是留在原位。
- ✅ 负坐标处理：`monitor_rect` 直接使用可为负的 `work_area.position`；托盘菜单定位 `menu_rect`（`geometry.rs:82-101`）用 `clamp(area.x, area.x + area.width - width)`，并有负原点单测（`geometry.rs:132-149`，area.x = -1920）。
  - ⚠️ 疑似缺陷：`Rect::centered`（`geometry.rs:38-45`）对 x/y 用 `f64::round()`（half away from zero），`center - width/2` 为 -0.5 时取 -1、+0.5 时取 +1，**正负坐标取整方向不对称**，主屏左侧显示器上岛中心可能偏 1 逻辑像素。
- ⚠️ 拓扑变化监听：仅 `auto_hide::start`（`auto_hide.rs:126-150`）用 **2.5 秒轮询** `available_monitors()` 的 `Debug` 字符串，变化且主窗口存在时调用 `reposition`。
  - ❌ **代码中未见处理**：没有 `WM_DISPLAYCHANGE` / `WM_SETTINGCHANGE` 事件监听，插拔显示器后最长 2.5 秒才重定位。
  - ⚠️ 依赖 `Monitor` 的 `Debug` 输出是否包含 `scale_factor`；若不包含，**仅修改系统缩放比例（不插拔）不会触发 reposition**。

### 1.5 y 基准使用 work_area

`reposition_now`（`layout.rs:144-149`）与 `prepare_shape`（`layout.rs:204`）都用 `area.y`（工作区顶部）作为 notch 形态的 y 基准；pill 形态额外下移 `46 + offset.y`。

⚠️ 静态分析结论（疑似缺陷）：任务栏位于屏幕**顶部**或**左侧**时，`work_area.y > 0`，notch 形态会贴在任务栏下沿而不是屏幕顶边，与「贴顶刘海」的形态约定不符。

---

## 2. 形态动画与 SetWindowRgn

### 2.1 状态机

`prepare_shape` → `advance_shape` → `finish_shape` / `abandon_shape`（`src-tauri/src/features/windowing/layout.rs:187-400`）。

- ✅ generation 机制：`prepare_shape` 每次递增 `s.shape_revision` 并写入 `ShapeMotion { id, position }`（`layout.rs:206-220`）；`advance_shape` 开头用 `.filter(|motion| motion.id == id)` 过滤（`layout.rs:316-324`），旧动画帧发现 id 不匹配即 `Ok(false)` 退出循环，**不会覆盖新位置**。
- ✅ 快速反向切换 / 快速连续切换：每次 `set_shape`（`actions.rs:37-57`）都重新 `prepare_shape`，旧任务在下一次 `advance_shape` 时立刻 `break`。`prepare_shape` 会先 `native::cancel_dragging(&window)`（`layout.rs:189`）并用 `outer_position()` 作为新起点，因此反向切换是从**实际当前位置**开始归位，不会跳变。
- ✅ 动画被打断：`prepare_shape` 失败时用 `rollback` 还原 `(shape, center, shape_motion, pending)`（`layout.rs:196, 239-243`）；帧执行失败时调用 `abandon_shape(app, motion.id)`（`layout.rs:271-279`），且 `abandon_shape` 只在 id 匹配时收尾（`layout.rs:372-378`），**不会误收尾新动画**。
- ✅ 窗口销毁：主窗口 `Destroyed` 事件清空 `pending/transition/shape_motion` 并 `generation += 1`（`creation.rs:167-176`）。
- ⚠️ 疑似缺陷（残留错误裁剪区）：`abandon_shape` 走的是 `finish_shape`，而 `finish_shape` 在 `s.pending.is_some()` 时**直接 return，不做任何 apply_geometry**（`layout.rs:385-387`）。若形态动画失败且此时恰有 `pending`（延迟收缩），裁剪区会停在 `protected`（较大）尺寸，直到 `finish_resize` 定时器触发（`layout.rs:502-510`，等待 5–30 秒）。这段时间内岛的可点击/可见区域大于实际渲染内容。
- ⚠️ 疑似缺陷：动画任务只在 `Err` 分支调用 `abandon_shape`；若进程被挂起（睡眠）后恢复，`tokio::time::interval` 会以 `MissedTickBehavior::Skip` 跳过后续帧，`elapsed` 已超过 `duration_ms`，首帧即 `progress >= 1.` → 立即 `finish_shape`。这一路径是收敛的，**不会残留**。但显示器切换导致 `target_monitor` 变化时，正在运行的 `motion.position` 仍指向旧显示器坐标，动画会把窗口拉到旧显示器的物理坐标上，直到拓扑轮询触发 `reposition`（`reposition_now` 会清空 `shape_motion`，`layout.rs:150-153`）。✅ 有兜底，但有最长 2.5 秒的窗口期。

### 2.2 SetWindowRgn 实现

`src-tauri/src/infrastructure/platform/window.rs:74-100`：

```rust
let left = ((backing.width - visible.width) * factor / 2.).round() as i32;
let right = left + (visible.width * factor).round() as i32;
let bottom = (visible.height * factor).round() as i32;
let region = CreateRectRgn(left, 0, right, bottom);
if SetWindowRgn(hwnd, region, 1) == 0 { DeleteObject(region); return Err(...); }
```

- ✅ 区域对象所有权正确：成功后不 DeleteObject（系统接管），失败才释放。
- ⚠️ 疑似缺陷：`left` 与 `right` 分别取整，`right = left + round(visible.width * factor)`。当 `(backing.width - visible.width) * factor / 2` 恰为 x.5 时，`left` 的取整方向决定整体左移或右移 0.5 物理像素；又因 `backing.width` 可能是非整数（见 1.2），`right` 可能超出窗口实际物理宽度 1px，导致**右侧 1px 被裁**。
- ⚠️ 若 `backing.width < visible.width`（状态不一致时），`left` 为负，`CreateRectRgn` 接受负坐标但 Windows 会把区域裁到窗口客户区，表现为**左侧内容被裁**。当前 `backing_rect` 与 `apply_geometry` 的调用路径均保证 `backing.width >= target.width`，但 `visible` 传入的是 `protected`（`layout.rs:493-501`），`protected.width = visible.width.max(width)`，而 `backing_rect` 只保证 `>= target.width`（此处 target 被改写为 `protected` 宽度），因此当前路径下不会为负。**静态结论：现状安全，但依赖调用方约定，无断言保护。**

### 2.3 `no_redirection_bitmap`

`src-tauri/src/features/windowing/creation.rs:58-61`：

```rust
// Transparent WebView2 content must not expose the HWND's redirected background
// when SetWindowRgn changes the visible area during an island transition.
#[cfg(windows)]
let builder = builder.no_redirection_bitmap(label != "standalone");
```

- ✅ 作用：设置 `WS_EX_NOREDIRECTIONBITMAP`（`tauri-2.12.5/src/window/mod.rs:614-621` 注释确认），使窗口不参与 DWM 重定向位图合成，避免透明窗口在 WebView 内容渲染前出现白闪，以及 SetWindowRgn 改变可见区时透出 HWND 背景。
- ⚠️ 风险（静态分析结论，未实际运行）：
  1. 该样式会关闭窗口的 DWM 重定向位图，**部分依赖 `PrintWindow` / `DwmSetWindowAttribute` 的截图路径可能抓不到该窗口内容**。本项目自带截图功能走 `xcap`/WGC（`infrastructure/platform/screenshot/windows.rs`），不抓自身窗口，影响面小。
  2. 已知 Windows 行为：带 `WS_EX_NOREDIRECTIONBITMAP` 的窗口在部分显卡驱动/远程桌面场景下可能出现残影或内容不刷新。
  3. `standalone` 窗口显式不启用（`label != "standalone"`），与其不透明背景一致，✅ 处理正确。

---

## 3. 自动隐藏与显隐

### 3.1 `should_hide` 逻辑

`src-tauri/src/features/windowing/auto_hide.rs:35-74`。

```rust
if fullscreen && fullscreen::any()? { return Ok(true); }
if names.is_empty() { return Ok(false); }
let candidates = xcap::Window::all()...;
for window in candidates {
    if window.pid().ok() == Some(std::process::id()) || window.is_minimized().unwrap_or(true) { continue; }
    if window.is_focused().unwrap_or(false)
        && window.app_name().ok().is_some_and(|name| names.contains(&normalize(&name)))
    { return Ok(true); }
}
```

- ✅ 排除自身进程、排除最小化窗口、仅对**当前前台窗口**匹配进程名单（不会因为后台有匹配进程就隐藏）。
- ⚠️ **确定缺陷（匹配对象与用户预期不符）**：`xcap 0.9.8` 的 `app_name()` 在 Windows 上返回**文件版本信息**字段，优先级为 `FileDescription → ProductName → ProductShortName → InternalName → OriginalFilename`，仅在无版本信息时才回退到模块文件名（`xcap-0.9.8/src/windows/impl_window.rs:214-306`）。`normalize`（`auto_hide.rs:28-33`）只做 `trim + to_lowercase + trim_end_matches(".exe")`。因此用户填写 `wechat.exe` 时，若该程序的 `FileDescription` 是「微信」或「WeChat」，**永远匹配不上**；反之填写「微信」才能命中。设置界面文案若引导用户填写 exe 名，则功能大概率失效。
  - 附带问题：`trim_end_matches(".exe")` 会反复剥离后缀（`a.exe.exe` → `a`），属轻微行为偏差。
- ⚠️ 性能：`hide-process-list` 非空时每 2.5 秒调用一次 `xcap::Window::all()`（全量枚举顶层窗口 + 逐个 `OpenProcess` + 读版本信息），同时开启全屏检测时每 2.5 秒还有一次 `EnumWindows`。**静态分析结论：CPU 开销可观，需实测。**

### 3.2 全屏检测

`src-tauri/src/infrastructure/platform/fullscreen/windows.rs:46-135`。

- ✅ 判定方式：枚举顶层窗口 → 过滤不可见 / 最小化 / `WS_DISABLED` / `WS_EX_TOOLWINDOW` / 桌面窗口 / Shell 窗口 / 类名 `Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd` / `DWMWA_CLOAKED` → 取 `DWMWA_EXTENDED_FRAME_BOUNDS`（失败回退 `GetWindowRect`）与 `MONITORINFO.rcMonitor` 比较，四边容差 2 物理像素（`fullscreen/mod.rs:31-35`）。
- ✅ 有真实 Win32 单测覆盖：无边框全屏、隐藏、禁用、工具窗口、最小化、工作区尺寸窗口、桌面/Shell 窗口（`fullscreen/windows/tests.rs:36-100`）。
- ✅ 不会误判「最大化窗口」：最大化尺寸等于 work_area 而非 rcMonitor，测试 `rejects_work_area_spanning_and_invalid_bounds` 明确排除。
- ⚠️ 静态分析结论（未实际运行）：
  - **跨显示器误判**：`any()` 的语义是「任一显示器存在其他进程的可见全屏窗口」（`windows.rs:116-119` 注释）。副屏上的全屏壁纸程序、屏保、全屏视频都会让**主屏的岛**一起隐藏，与用户「只隐藏我正在看的那个屏」的直觉可能不符。
  - **UWP 应用**：`ApplicationFrameHost` 宿主窗口可见且尺寸等于显示器时会被判定为全屏；UWP 真实内容窗口通常是 cloaked，会被过滤。行为取决于具体应用，**需手测**。
  - **独占全屏游戏（DXGI Exclusive）**：通常有覆盖整屏的可见 `WS_POPUP` 窗口，可被检测；但部分游戏使用 overlay/cloaked 窗口，**可能漏判**。
  - **锁屏 / UAC 提示**：`LogonUI.exe` 的全屏窗口会被判定为全屏，岛会隐藏（符合预期），唤醒后由 2.5 秒轮询恢复。

### 3.3 generation 守卫与竞态

- ✅ `check()`（`auto_hide.rs:76-124`）：先读取 `visibility_generation` 作为 `revision`，在锁外执行耗时的 `should_hide`，回到锁内先比较 `revision != s.visibility_generation` 再决策（`auto_hide.rs:90-99`）。期间若有手动 show/hide 改变了 generation，本次结果被丢弃，**不会竞态覆盖**。
- ✅ `hide_main`（`visibility.rs:74-99`）：先自增 `visibility_generation`，180ms 后在锁内校验 `(manually_hidden || auto_hidden) && visibility_generation == generation` 才真正 `hide()`。
- ✅ `clear_hidden`（`visibility.rs:44-49`）在 show 路径上同时自增 generation，使延迟中的隐藏任务失效。
- ⚠️ 疑似缺陷：`hide_main` **先改状态（`manually_hidden = true`）再执行 `window.eval(...)`**，且 `eval` 用 `?` 直接返回错误（`visibility.rs:78-83`）。若窗口已销毁或 eval 失败，状态已是「手动隐藏」但窗口仍可见，且 `visibility_generation` 已自增，后续 `auto_hide::check` 因 `s.manually_hidden` 为真而直接 return（`auto_hide.rs:96`），**岛会一直显示且无法被自动隐藏逻辑恢复**，直到用户手动按快捷键。

### 3.4 explorer 重启 / 休眠唤醒 / 锁屏 / 切换用户 的恢复代码

| 场景 | 结论 | 依据 |
| --- | --- | --- |
| explorer 重启 → Shell Hook 重注册 | ✅ 有（仅 IM 通知线程） | `features/im_notify/mod.rs:304-332`：注册 `TaskbarCreated` 消息、放行消息过滤、`TaskbarCreated` 到达时重新 `RegisterShellHookWindow` |
| explorer 重启 → **主窗口/托盘图标恢复** | ❌ **代码中未见处理** | `app/tray.rs:26-72` 只用 `TrayIconBuilder` 建图标，全仓检索 `TaskbarCreated` 仅命中 `im_notify`。explorer 重启后 `Shell_NotifyIcon` 图标会消失，需重启应用 |
| 休眠唤醒 | ⚠️ 部分 | `app/lifecycle.rs:27` `RunEvent::Resumed => runtime::changed(app)`，仅唤醒 `features/runtime` 的定时器/剪贴板循环（`runtime/mod.rs:178-182`）。**无窗口重定位、无 WebView 恢复、无 SMTC 重连** |
| SMTC 重连 | ❌ **代码中未见处理** | `features/media/mod.rs:184-215`：`Monitor::open()` 失败直接进入错误分支退出线程；循环内 `monitor.wait_for_changes()` 出错只 `eprintln!`（`mod.rs:193-194`），**不重建 Monitor**。WinRT 会话管理器在休眠/锁屏后失效时，媒体信息将永久不可用直到重启应用 |
| 锁屏 / 切换用户 | ❌ **代码中未见处理** | 全仓无 `WTSRegisterSessionNotification` / `WM_SESSION_CHANGE` / `WM_WTSSESSION_CHANGE` 相关代码 |
| 显示器 DPI 变化 | ⚠️ 部分 | `creation.rs:180-183` `ScaleFactorChanged` → `layout::reclip`（只重算裁剪区），**不重设窗口尺寸/位置**，状态里的 `backing/visible` 逻辑尺寸不更新 |

---

## 4. 置顶与层级

- ✅ 窗口创建时的层级策略（`creation.rs:86-87`）：
  ```rust
  .skip_taskbar(label != "standalone" && label != "guide")
  .always_on_top(label != "standalone" && label != "guide")
  ```
  即 main / splash / tray-menu / capture / agent-voice-input / cli-glow 全部置顶且跳过任务栏；standalone、guide 为普通窗口（会出现在任务栏与 Alt+Tab）。
- ✅ 运行时置顶切换：`menu_action("toggle-always-on-top")`（`actions.rs:76-91`）同步 main / cli-glow / agent-voice-input 三个窗口，并调用 `raise_main`。
- ✅ `raise_main`（`visibility.rs:65-72`）= `set_always_on_top(topmost)` + `native::raise`（`platform/window.rs:176-200`，`SetWindowPos(HWND_TOPMOST|HWND_TOP, SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE)`），**不抢键盘焦点**。
- ✅ 效果窗口（cli-glow / agent-voice-input）层级约束：`show_below`（`platform/window.rs:119-172`）通过 `SetWindowSubclass` 在 `WM_WINDOWPOSCHANGING` 时把 `hwndInsertAfter` 强制改为主窗口 HWND，保证效果窗口始终在岛**下方**；`WM_NCDESTROY` 时自动卸载子类；`IsWindow(reference)` 校验防止主窗口销毁后访问失效句柄。**并有真实 Win32 单测验证两种层级下的首帧位置**（`platform/window.rs:206-317`）。
- ⚠️ 静态分析结论（未实际运行）：
  - **全屏游戏冲突**：`HWND_TOPMOST` 会覆盖窗口化/无边框全屏游戏顶部。未开启「全屏自动隐藏」时，岛会遮挡游戏画面顶部。代码中**没有**针对独占全屏游戏的置顶豁免。
  - **托盘菜单 vs 主窗口**：两者都是 topmost（`creation.rs:87`）。`present_main` / `raise_main` 会 `SetWindowPos(HWND_TOPMOST)`，若托盘菜单正在显示且此时触发 `show_main`（例如 2.5 秒轮询的自动隐藏状态翻转），主窗口可能被抬到托盘菜单之上。`auto_hide::check` 只在 `auto_hidden` 状态变化时才调用 show（`auto_hide.rs:106-110`），概率低但存在。
  - **Alt+Tab**：main 窗口 `skip_taskbar(true)` 在 Windows 上等价于 `WS_EX_TOOLWINDOW`，因此**不出现在 Alt+Tab**，符合「灵动岛」定位。

---

## 5. 快捷键

`src-tauri/src/features/windowing/shortcuts.rs`。

### 5.1 SHORTCUTS 表（`shortcuts.rs:35-50`）

| key | 默认值 |
| --- | --- |
| `hide-hotkey` | `Alt+X` |
| `quit-hotkey` | `Alt+C` |
| `screenshot-hotkey` | `Alt+A`（非 macOS） |
| `toggle-shape-mode-hotkey` | `Alt+E` |
| `agent-voice-input-hotkey` | `Alt+P` |
| `reset-position-hotkey` / `show-settings-window-hotkey` / `toggle-passthrough-hotkey` / `toggle-tray-hotkey` / `toggle-ui-lock-hotkey` / `open-clipboard-history-hotkey` / `next-song-hotkey` / `play-pause-song-hotkey` | 空（不注册） |

### 5.2 注册冲突与失败处理

- ❌ **确定缺陷：被其它程序占用时静默失败**。`register_shortcuts`（`shortcuts.rs:147-149`）：
  ```rust
  if let Err(error) = app.global_shortcut().register(parsed) {
      eprintln!("[Shortcut] {key}: {error}");
  }
  ```
  只写 stderr。release 构建是 `windows_subsystem = "windows"`（`main.rs:21`），**没有控制台**，用户完全无感知；设置界面也不会显示该快捷键是否注册成功。
- ❌ **确定缺陷：配置值解析失败会导致整个应用启动失败**。`shortcuts.rs:141`：
  ```rust
  let parsed: Shortcut = shortcut.parse().map_err(|e| format!("{key}: {e}"))?;
  ```
  一旦某个 key 的持久化值无法解析（例如历史版本遗留格式），`register_shortcuts` 直接返回 Err → `app/setup.rs:70` 用 `?` 上抛 → `app/mod.rs:78` `.expect("Failed to initialize eIsland")` **panic**。结果是：改坏一个快捷键配置，程序完全无法启动，且无任何提示。
- ✅ 运行时修改路径的错误处理更完善：`handle` 的 `set` 分支（`shortcuts.rs:86-126`）先 `register`（失败则 `?` 返回给前端）→ 写 store（失败则回滚注销）→ 注销旧绑定。顺序正确。
- ✅ 防重复注册：`is_registered` 检查（`shortcuts.rs:144-146`），resume 可重复调用。
- ✅ 录制时挂起：`hotkey:suspend` 调用 `unregister_all()`（`shortcuts.rs:60-65`）。

### 5.3 退出时是否 unregister_all

❌ **代码中未见处理**。`app/lifecycle.rs:25-43` 的 `RunEvent::Exit` 只调用 `services::stop(app)`（`app/services.rs:39-46`）与覆盖率 flush。全仓唯一的 `unregister_all` 在 `shortcuts.rs:62`（录制挂起）。进程退出时 OS 会自动释放热键，`app.restart()` 也会先退出旧进程，因此**实际风险低**，但属于缺失的显式清理。

---

## 6. single-instance

- 配置：`app/mod.rs:43-50` 注册 `tauri_plugin_single_instance::init`，回调里 `features::windowing::show_main(&handle)`。
- 实现（`tauri-plugin-single-instance-2.5.5/src/platform_impl/windows.rs:77-181`）：
  - 互斥体名 = `{identifier}-sim` = `com.pyisland.eisland-sim`（`semver` feature 未启用，`Cargo.toml:19` 为 `tauri-plugin-single-instance = "2"`，默认 features 不含 semver）。
  - 第二个进程 `CreateMutexW` 得到 `ERROR_ALREADY_EXISTS` → 轮询最多 40×25ms = 1s 查找 `{id}-siw` 窗口 → `AllowSetForegroundWindow` → `SendMessageTimeoutW(WM_COPYDATA, 10s)` 转发 cwd+argv → `app.cleanup_before_exit()` → `std::process::exit(0)`。
- ✅ 第二个进程的行为：不会创建任何窗口，把参数转给首个实例后立即退出；首个实例收到回调后显示灵动岛。
- ⚠️ 静态分析结论：
  - **不会被「不同路径启动」绕过**：互斥体名只取决于 `identifier`，绿色版放在不同目录、安装版与便携版并存，都会命中同一互斥体，**不会多开**（符合预期）。
  - **可被「不同用户 / 不同完整性级别」绕过**：命名互斥体在默认 DACL 下不跨用户、不跨 Session 共享；以管理员身份运行的同时普通用户再启动，会各开一个实例，出现两个岛。
  - **CLI 模式不受单实例约束**：`app/mod.rs:31-41` 中 `--verify-update-artifact`、`run_hook_cli`、`--smtc-sessions(-watch)` 在单实例插件之前 return，这些子命令可以多开（设计意图，注释已说明）。
  - ⚠️ 转发超时 10s：若首个实例主线程卡死（例如 WebView2 初始化阻塞），第二个进程会挂 10 秒才退出。

---

## 7. WebView2 兜底与安全配置

### 7.1 未安装 / 崩溃检测与降级

- ❌ **代码中未见处理**。全仓检索 `WebView2` / `webview_version` 只命中注释（`creation.rs:58, 88`、`app/mod.rs:61`）。
- `WebviewWindowBuilder::build()` 失败 → `creation.rs:107-108` `map_err` → `app/setup.rs:51` `?` → `app/mod.rs:78` `.expect(...)` panic。**release 无控制台，用户看到的是「双击没反应」**。
- `tauri.conf.json` 未配置 `bundle.windows.webviewInstallMode`，走 Tauri 默认行为（未安装时由安装器/运行时引导下载 WebView2）。⚠️ 静态分析结论，未实际运行：默认 `downloadBootstrapper` 需要联网且会弹出安装提示，离线机器上安装会失败。
- ❌ 无 WebView2 进程崩溃（`msedgewebview2.exe` 退出）后的窗口重建逻辑。主窗口 `Destroyed` 事件只清状态（`creation.rs:167-176`），不会自动 `create("main")`，需用户手动触发 show。

### 7.2 `withGlobalTauri: true` 与 `csp: null` 的安全影响

`tauri.conf.json:12-19`：

```json
"app": {
  "withGlobalTauri": true,
  "windows": [],
  "security": { "csp": null },
  "macOSPrivateApi": true
}
```

- ⚠️ **确定的安全弱点**：`csp: null` 表示**完全不启用 CSP**；`withGlobalTauri: true` 把 `window.__TAURI__` 暴露给页面（前端 `src/tauri/runtime.ts:35` 直接使用）。`capabilities/windows.json` 只授予 `core:event:default`，但 `desktop_ipc` 是通过 `invoke_handler` 注册的**自定义命令**，Tauri 2 中自定义命令默认对所有窗口可用，不受 capability 约束。`commands/desktop.rs:38` 只校验 `windowing::LABELS.contains(&window.label())`（8 个窗口全部在白名单内），只有少数命令额外用 `source()` 限定来源窗口。
  - 后果：任一渲染进程（main / splash / guide / standalone / tray-menu / capture / agent-voice-input / cli-glow）一旦发生 XSS（例如渲染未转义的富文本、歌词、通知内容、网页标题），攻击者即可直接调用 `desktop_ipc` 执行 `app:quit`、`app:restart`、`store:write`（任意键）、`files:*`、`clipboard:write-text`、`updater:*` 等。
- ⚠️ `on_navigation`（`creation.rs:100-106`）允许 `tauri` / `http` / `https` 且 host 为 `tauri.localhost | localhost | 127.0.0.1`。**允许明文 HTTP 导航到本机服务**，若本机有可被劫持的 localhost 服务，页面可被导航过去并保留 `__TAURI__` 权限。
- ✅ `on_new_window`（`creation.rs:92-99`）只允许 http/https 交给系统浏览器打开，其余一律 `Deny`。
- ✅ `desktop_ipc` 对 `capture-ocr*` / `capture-translate` 限定来源为 capture 窗口，对 `updater:startup-auto-check-*` 限定为 main 窗口（`commands/desktop.rs:41-52`）。

---

## 8. NSIS 安装 / 卸载

### 8.1 配置

`tauri.conf.json:20-40`：

```json
"bundle": {
  "active": true,
  "targets": ["nsis"],
  "icon": ["../resources/icon/eisland_256x256.ico"],
  "resources": { "resources/native/": "native/", "../resources/qishui-auth-v6/": "qishui-auth-v6/" },
  "createUpdaterArtifacts": true,
  "windows": { "nsis": {
    "installMode": "currentUser",
    "installerIcon": "../resources/icon/eisland_256x256.ico",
    "uninstallerIcon": "../resources/icon/eisland_256x256.ico"
  } }
}
```

- ❌ **src-tauri 下没有任何自定义 NSIS 模板**（检索 `*.nsi` / `*.nsh` 无结果，`src-tauri` 下只有 `build.rs`、`Cargo.toml`、`tauri.conf.json`、`capabilities/`、`gen/`、`resources/`、`src/`、`tests/`、`examples/`）。**安装器由 Tauri 内置 NSIS 模板生成**。
- ⚠️ 本机 cargo registry 中没有 `tauri-bundler` 源码（它属于 tauri-cli 的构建依赖，不在本项目依赖树内），因此**以下为 Tauri 官方文档与模板的已知行为，未从源码逐行验证**。

### 8.2 已知行为评估

| 项目 | 结论 | 说明 |
| --- | --- | --- |
| 安装位置 | `installMode: currentUser` → `%LOCALAPPDATA%\eIsland` | 不需要管理员权限；用户名含中文/空格时路径带中文/空格 |
| 覆盖升级 | ✅ 内置模板会检测并静默卸载旧版本后安装新版本 | 已知行为；升级前会尝试结束运行中的进程 |
| 卸载后用户数据 | ✅ 保留 | 未配置 `deleteAppDataOnUninstall`（默认 `false`）。业务数据位于 `%APPDATA%\com.pyisland.eisland\eIsland_store`（`infrastructure/storage/paths.rs:24-35`），旧路径为 `%APPDATA%\eIsland\eIsland_store`，均在安装目录之外 |
| 注册表清理 | ✅ 内置模板会删除 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\{identifier}`、开始菜单/桌面快捷方式 | 已知行为 |
| **auto-launch 注册项清理** | ❌ **未清理** | 内置模板不删除 `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Run\eIsland` 与 `StartupApproved\Run\eIsland`（由 `auto-launch` 写入，见第 10 节）。卸载后残留指向已删除 exe 的开机启动项，Windows 启动时会报「找不到文件」 |
| 中文/空格安装路径 | ✅ NSIS 使用 Unicode 构建，支持中文路径 | 已知行为；**但**开机自启注册值未加引号，空格路径会导致自启失败（见第 10 节） |

---

## 9. updater

关键文件：`features/updater/mod.rs`、`sources.rs`、`verification.rs`、`tests.rs`。

### 9.1 三条错误路径

| 路径 | 错误处理 | 用户提示 |
| --- | --- | --- |
| **feed 不可达** | `check_feed`（`mod.rs:127-144`）配置 `timeout(15s)` + `connect_timeout(10s)` + `read_timeout(30s)`；`Error::Reqwest/Network` → `updater_error` 映射为 `NATIVE_UPDATE_NETWORK_FAILED`（`mod.rs:38-56`） | `updater:check` 返回 `{available:false, error:"NATIVE_UPDATE_NETWORK_FAILED"}`（`mod.rs:221-224`，**不抛异常**）；`updater:download` 返回 `false` 并 `publish("updater:error")`（`mod.rs:251-254`）。前端 `useUpdateSettingsState.ts:46-60` 有完整错误码 → i18n 映射 ✅ |
| **签名校验失败** | `Error::Minisign/Base64/SignatureUtf8/SignedVersionMismatch/MissingSignedVersion` → `NATIVE_UPDATE_VERIFICATION_FAILED`。manifest 阶段由插件校验版本签名，installer 字节在 `download()` 内校验，`install()` 再校验一次（`mod.rs:264-268` 注释） | 同上映射 → `settings.update.errors.verificationFailed` ✅ |
| **下载中断** | `update.download(...)` 返回 Err → `updater_error`；另有 2GB 硬上限 `MAX_INSTALLER`（`mod.rs:36, 237, 245`）通过 `tokio::select!` + watch channel 提前中止，返回 `NATIVE_UPDATE_SIZE_INVALID` | `updater:error` 事件 + `updater:download` 返回 `false` ✅。⚠️ `NATIVE_UPDATE_SIZE_INVALID` **未出现在前端错误码映射表**（`useUpdateSettingsState.ts:46-60`），会走 `updateErrorMessage` 的 fallback 显示原始英文错误码 |

### 9.2 `pubkey: ""` + `requireSignedVersion: true`

- `tauri.conf.json:42-45`：`"pubkey": ""`，`"requireSignedVersion": true`。
- `check_feed`（`mod.rs:117-126`）在发起任何网络请求前显式拦截：
  ```rust
  let key = app.config().plugins.0.get("updater").and_then(|c| c["pubkey"].as_str()).unwrap_or("");
  if key.trim().is_empty() {
      return Err("NATIVE_UPDATE_SIGNING_KEY_NOT_CONFIGURED".into());
  }
  ```
- ❌ **确定缺陷（功能不可用）**：当前仓库状态下，**所有 `updater:check` / `updater:download` 都会立即失败**，错误码 `NATIVE_UPDATE_SIGNING_KEY_NOT_CONFIGURED`（前端映射为 `settings.update.errors.signingUnavailable`）。用户永远收不到更新。
- ✅ **安全上是 fail-closed**：不会因为空公钥而跳过签名校验（`tauri-plugin-updater-2.14.1/src/updater.rs:1898-1954` 中 `require_signed_version` 会拒绝无版本签名的包；空 pubkey 本身也会让 Minisign 校验失败）。不会出现「空公钥 = 不校验」的危险降级。
- ⚠️ 注意 `verification.rs:74-76` 使用 `option_env!("TAURI_UPDATER_PUBLIC_KEY")`（编译期环境变量），而 `check_feed` 读的是 `tauri.conf.json`。**两者不是同一来源**：即使构建时注入了 `TAURI_UPDATER_PUBLIC_KEY`，只要 `tauri.conf.json` 的 `pubkey` 仍为空，运行时更新检查依然全部失败。发布流程必须同步改写 `tauri.conf.json`。

### 9.3 防降级攻击

- ✅ 版本比较由插件默认比较器完成：未设置 `version_comparator` 时，「只有远端版本大于当前版本才安装」（`tauri-plugin-updater-2.14.1/src/updater.rs:240-245` 文档说明）。项目代码没有覆盖该比较器。
- ✅ 测试覆盖：`updater/tests.rs:166-185` `official_comparator_rejects_equal_and_older_versions_and_accepts_newer` 断言 `0.0.1`、`0.1.0`（相对 fixture 的 99.0.0）不返回更新，`0.1.1` 返回更新，非法版本报错。
- ✅ 缓存失效：`updater:check` 在 version / signature / download_url 任一变化时清空已下载缓存（`mod.rs:186-196`），测试 `ipc_checks_and_failed_version_switches_invalidate_cached_installer_without_installing` 覆盖。
- ⚠️ 但 `updater:install` 直接使用缓存的 `Downloaded`（`mod.rs:256-270`），**安装前不再重新 check**。若缓存未被 `updater:check` 刷新（前端不调用 check），理论上可以安装一个已被服务端撤回的版本。签名仍然有效，属于「撤回窗口」问题。

### 9.4 多源回退与 SSRF / URL 注入

`sources.rs:64-93` 的 `endpoint(source, resolved)`：

```rust
Some("tencent-cos" | "aliyun-oss") => resolved.and_then(Value::as_str)...to_owned(),
Some("github") => std::env::var("EISLAND_TAURI_UPDATE_GITHUB_URL")...,
Some("cloudflare-r2") => std::env::var("EISLAND_TAURI_UPDATE_R2_URL")...,
_ => std::env::var("EISLAND_TAURI_UPDATE_ESA_URL")...,
```

- ⚠️ **疑似缺陷（前端可控的任意 HTTPS 请求 / 有限 SSRF）**：`resolved` 参数来自 IPC `args.get(1)`（`mod.rs:152`），前端 `src/tauri/api.ts:1626/1633` 把 `resolvedUrl` 直接传入。该 URL 由 `fetchUpdateSourceUrl(sessionToken, source)` 从服务端获取，但**原生侧不校验域名白名单**，只做：
  - `secure_url`：拒绝带 username/password、要求 https（debug 下允许 localhost/127.0.0.1/::1 的 http）（`sources.rs:25-42`）；
  - 路径规范化：必须以 `.json` 或 `/tauri-latest.yml` 结尾，否则按目录拼接（`sources.rs:71-90`）。
  - 因此**任何 HTTPS 主机**（包括 `https://192.168.1.1/x.json`、`https://internal.corp/...`）都可被指定为 feed 地址。结合 `csp: null` + `withGlobalTauri`，XSS 即可借此发起任意 HTTPS GET（响应内容受 manifest 结构限制）。
  - 实际危害受签名校验约束：pubkey 非空时，攻击者无法让未签名 installer 被安装。但**当前 pubkey 为空 → 直接拒绝**，所以此路径当前不可利用。
- ✅ `download_url`（`sources.rs:44-63`）改写下载 URL 时，只取 manifest 声明 URL 的**最后一段文件名**，要求非空、不含 `%`、以 `-setup.exe` 结尾，再 `feed.join(name)`。文件名不含 `/`，**无法路径穿越**。测试 `cdn_routes_installer_bytes_without_rewriting_signed_origin_or_github_urls` 覆盖了 `file.zip`、`%2F-setup.exe`、空路径等拒绝分支。
- ⚠️ 环境变量覆盖：`EISLAND_TAURI_UPDATE_ESA_URL` / `_GITHUB_URL` / `_R2_URL` 可在**运行时**改写默认 feed（`sources.rs:67-69`）。能设置进程环境变量的攻击者即可劫持更新源（签名仍是最后防线）。
- ⚠️ `verification.rs:62-92` 的 `--verify-update-artifact` CLI 在单实例之前执行（`app/mod.rs:31-33`），接受任意 installer 路径与签名文件路径，**只做校验不执行**，风险可控。

---

## 10. auto-launch

`src-tauri/src/features/settings/autostart.rs`。

### 10.1 注册行为

```rust
fn register(app: &AppHandle, enabled: bool, args: &[&str]) -> Result<()> {
    let executable = std::env::current_exe()...;
    let mut builder = auto_launch::AutoLaunchBuilder::new();
    builder.set_app_name(&app.package_info().name)
           .set_app_path(&executable.to_string_lossy())
           .set_args(args);
    #[cfg(windows)]
    builder.set_windows_enable_mode(auto_launch::WindowsEnableMode::CurrentUser);
    ...
}
```

### 10.2 注册表写入位置

- ✅ `WindowsEnableMode::CurrentUser` → `auto-launch-0.6.0/src/windows.rs:6`：
  `SOFTWARE\Microsoft\Windows\CurrentVersion\Run`，根键 `HKEY_CURRENT_USER`。
- ✅ 同时写 `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run`（任务管理器「启动」选项卡的启用标记，`windows.rs:8-11, 80-96`）。
- 值名 = `app.package_info().name` = `eIsland`（`tauri.conf.json:3` 的 `productName`）。

### 10.3 中文 / 空格路径

- ✅ **中文路径安全**：`windows_registry::Key::set_string` 使用宽字符，注册表值为 UTF-16。
- ❌ **确定缺陷：空格路径导致开机自启失效**。`auto-launch-0.6.0/src/windows.rs:74-78`：
  ```rust
  root_key.create(AL_REGKEY)?.set_string(
      &self.app_name,
      format!("{} {}", &self.app_path, &self.args.join(" ")),
  )?;
  ```
  **路径未加引号**。当安装路径含空格时（`installMode: currentUser` + 用户名含空格，如 `C:\Users\John Doe\AppData\Local\eIsland\eIsland.exe`），注册值变成 `C:\Users\John Doe\AppData\Local\eIsland\eIsland.exe --high-priority`，Windows 会把 `C:\Users\John` 当作程序路径，**开机自启彻底失效**。即使无参数（`enabled` 模式），空 `args` 也只多一个尾随空格，路径本身仍无引号。
  - 修复方向：自行拼接带引号的命令行写入注册表，或改用 `Startup` 文件夹快捷方式。

### 10.4 状态一致性

- ⚠️ 疑似缺陷：`update()`（`autostart.rs:61-70`）**先写 store 再注册**；若注册失败，store 已是新值但注册表未变更，函数返回 Err，`handle` 打印日志并返回 `false`（`autostart.rs:116-120`）。UI 上「已启用」与实际注册表不一致。测试 `registration_failure_remains_an_error_and_keeps_legacy_persistence_order`（`autostart.rs:174-182`）明确固化了这一「legacy」顺序。
- ⚠️ `handle` 在 `spawn_blocking` 内**持有 store 锁**执行注册表 IO（`autostart.rs:104-110`），期间所有其它 store 读写（含 2.5 秒轮询的 auto_hide）都会阻塞。
- ⚠️ 应用只读自己的 store key（`autostart.rs:96-100`），**从不调用 `entry.is_enabled()`** 校验注册表真实状态；用户若在任务管理器里禁用了启动项，UI 仍显示「已启用」。

### 10.5 `--high-priority` 参数无人解析

- `autostart.rs:51-57` 在 `high-priority` 模式下注册参数 `--high-priority`。
- ❌ **确定缺陷**：全仓检索 `--high-priority` / `high_priority`，Rust 侧只有 `autostart.rs` 自身（写入注册表）与 `features/agent/tools.rs:793` 的设置项描述文案；`main.rs`、`lib.rs`、`app/mod.rs` **都没有读取或解析该参数**，也没有任何进程优先级提升代码（无 `SetPriorityClass` / `HIGH_PRIORITY_CLASS`）。因此「以高优先级启动，更早完成加载」这一 UI 承诺（`AutostartSettingsPage.tsx:132`）**实际没有任何效果**。

### 10.6 卸载时清理

❌ **代码中未见处理**。NSIS 由 Tauri 内置模板生成，无自定义 `NSIS_HOOK_PREUNINSTALL` 钩子；`autostart.rs` 也没有提供「卸载前调用 disable」的入口。卸载后 `HKCU\...\Run\eIsland` 与 `StartupApproved\Run\eIsland` 都会残留。

---

## 问题清单（按严重度排序）

### P0 — 确定缺陷

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| 1 | **更新功能完全不可用** | `tauri.conf.json:43` + `updater/mod.rs:117-126` | `pubkey` 为空 → `check_feed` 直接返回 `NATIVE_UPDATE_SIGNING_KEY_NOT_CONFIGURED`，所有检查/下载失败。安全上 fail-closed，但功能 100% 失效 |
| 2 | **快捷键配置损坏导致应用无法启动** | `shortcuts.rs:141` → `setup.rs:70` → `app/mod.rs:78` | `parse()?` 上抛到 `.expect()` panic；release 无控制台，用户看到「双击没反应」且无法自救 |
| 3 | **explorer 重启后托盘图标永久消失** | `app/tray.rs:26-72` | 全仓仅 `im_notify` 的隐藏窗口处理 `TaskbarCreated`；主进程无任何重注册/重建逻辑 |
| 4 | **SMTC 无重连机制** | `media/mod.rs:184-215` | `Monitor::open()` 失败不重试；循环内 `wait_for_changes()` 出错只打日志。休眠/锁屏后媒体功能永久失效 |
| 5 | **空格安装路径下开机自启失效** | `auto-launch-0.6.0/src/windows.rs:74-78` | 注册值未加引号；`currentUser` 安装模式下用户名含空格即触发 |
| 6 | **卸载不清理开机自启注册项** | 无 NSIS 钩子 + `autostart.rs` 无卸载入口 | 卸载后残留 `HKCU\...\Run\eIsland` 与 `StartupApproved\Run\eIsland` |
| 7 | **`--high-priority` 参数无人解析** | `autostart.rs:51-57` vs `app/mod.rs` | 注册了参数但全链路不读取，「高优先级启动」承诺无效 |
| 8 | **`hide-process-list` 匹配对象错误** | `auto_hide.rs:28-33, 66-68` + `xcap impl_window.rs:214-306` | xcap `app_name()` 返回版本信息 `FileDescription/ProductName`，用户填 exe 名大概率永不匹配 |
| 9 | **`csp: null` + `withGlobalTauri: true` + 自定义命令无窗口级授权** | `tauri.conf.json:13,16` + `capabilities/windows.json` + `commands/desktop.rs:38` | 任一渲染进程 XSS 即可调用全部 `desktop_ipc` 命令（`app:quit`/`store:write`/`files:*` 等） |
| 10 | **WebView2 未安装 / 创建失败无兜底提示** | `creation.rs:107` → `setup.rs:51` → `app/mod.rs:78` | 直接 panic，无检测、无降级、无提示；`webviewInstallMode` 未配置 |

### P1 — 确定缺陷（影响可控）

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| 11 | 快捷键被占用时静默失败 | `shortcuts.rs:147-149` | 仅 `eprintln!`，release 无控制台，UI 无提示 |
| 12 | `backing_rect` 不对 width 取整 | `geometry.rs:73-80`、`setup.rs:54` | scale 非 5 倍数时 backing.width 为小数，窗口尺寸/裁剪区/状态中心取整规则不一致 |
| 13 | 退出时未调用 `unregister_all` | `app/lifecycle.rs:28-34` | 仅 `hotkey:suspend` 调用；实际风险低（OS 自动释放） |
| 14 | `on_navigation` 允许明文 HTTP 到 localhost/127.0.0.1 | `creation.rs:100-106` | 配合 `withGlobalTauri` 扩大攻击面 |
| 15 | `hide_main` 先改状态再 eval | `visibility.rs:76-83` | eval 失败时状态与实际不一致，且 auto_hide 因 `manually_hidden` 直接 return，岛无法自动恢复 |
| 16 | `NATIVE_UPDATE_SIZE_INVALID` 未映射为用户文案 | `useUpdateSettingsState.ts:46-60` | 前端会显示原始英文错误码 |
| 17 | `store:write` 可绕过设置校验 | `commands/storage.rs:48-63` | 任意窗口可写任意 key（如 `island-scale`、`autostart-mode`），不触发 validate / reposition / 注册 |

### P2 — 疑似缺陷 / 建议改进（静态分析结论，需手测确认）

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| 18 | 跨不同 DPI 显示器时几何错位 | `layout.rs:53-62` vs `layout.rs:104-109` vs `platform/window.rs:74-100` | `monitor_rect` 用目标显示器 DPI，`LogicalSize/Position` 与 `clip_at_scale` 用窗口当前 DPI |
| 19 | `ScaleFactorChanged` 只 reclip 不 reposition | `creation.rs:180-183` | DPI 变化后窗口物理尺寸被系统重设，状态逻辑尺寸未重算 |
| 20 | 负坐标取整方向不对称 | `geometry.rs:38-45` | `f64::round` half-away-from-zero，主屏左侧显示器中心可能偏 1 逻辑像素 |
| 21 | work_area 顶部作为 y 基准 | `layout.rs:144-149, 204` | 任务栏在顶部时 notch 形态贴在任务栏下方而非屏幕顶边 |
| 22 | 全屏检测跨显示器 | `fullscreen/windows.rs:116-119` | 任一显示器全屏即隐藏；副屏全屏壁纸/屏保会让主屏岛一起隐藏 |
| 23 | 每 2.5 秒两次全量窗口枚举 | `auto_hide.rs:59,131` | `xcap::Window::all()` + `EnumWindows`，CPU 开销需实测 |
| 24 | 显示器拓扑靠 2.5 秒轮询 | `auto_hide.rs:129-145` | 无 `WM_DISPLAYCHANGE` 事件；插拔后最长 2.5s 才重定位；显示器改名会静默回退主屏 |
| 25 | 形态动画失败且有 pending 时裁剪区残留 | `layout.rs:380-400` | `finish_shape` 在 `pending.is_some()` 时直接返回，裁剪区停在 protected 尺寸，最长 5–30 秒 |
| 26 | `clip_at_scale` 的 left/right 分别取整 | `platform/window.rs:84-85` | 可能导致右侧 1px 被裁；无 `left >= 0` 断言保护 |
| 27 | 单实例可被不同用户/完整性级别绕过 | `tauri-plugin-single-instance windows.rs:92-95` | 管理员 + 普通用户可双开；转发超时 10s，首实例卡死时第二进程挂 10 秒 |
| 28 | updater feed URL 由前端可控（有限 SSRF） | `sources.rs:64-93` + `mod.rs:152` | 无域名白名单；当前因 pubkey 为空不可利用 |
| 29 | 环境变量可覆盖默认 feed | `sources.rs:67-69` | `EISLAND_TAURI_UPDATE_*_URL` 运行时生效 |
| 30 | `updater:install` 不重新 check | `mod.rs:256-270` | 存在「服务端撤回版本仍可安装」的窗口（签名仍有效） |
| 31 | autostart 先写 store 再注册 | `autostart.rs:61-70` | 注册失败时 UI 与注册表不一致（已被单测固化为 legacy 行为） |
| 32 | autostart 在持 store 锁时做注册表 IO | `autostart.rs:104-110` | 阻塞 2.5 秒轮询等所有 store 访问 |
| 33 | 从不调用 `is_enabled()` 校验真实注册状态 | `autostart.rs:96-100` | 任务管理器禁用后 UI 仍显示「已启用」 |
| 34 | 置顶与全屏游戏冲突 | `creation.rs:87`、`platform/window.rs:176-200` | 未开全屏自动隐藏时 `HWND_TOPMOST` 会遮挡游戏顶部；无独占全屏豁免 |
| 35 | 主窗口可能盖住托盘菜单 | `visibility.rs:65-72` + `creation.rs:87` | 两者均 topmost，auto_hide 状态翻转触发 `raise_main` 时存在覆盖可能 |
| 36 | 无锁屏 / 切换用户恢复逻辑 | 全仓 | 无 `WTSRegisterSessionNotification` / `WM_SESSION_CHANGE` |
| 37 | 无 WebView2 崩溃后窗口重建 | `creation.rs:167-176` | 主窗口 `Destroyed` 只清状态，不自动重建 |
| 38 | `no_redirection_bitmap` 的驱动/远程桌面兼容性 | `creation.rs:58-61` | 已知在部分环境下可能残影；本项目截图不抓自身窗口，影响面小 |

---

## 手测清单

> 每条含：操作步骤 → 预期结果 → 风险等级。请按编号逐条执行并记录实际结果。

### A. 启动与生命周期

| # | 操作步骤 | 预期结果 | 风险 |
| --- | --- | --- | --- |
| A1 | 安装到**用户名含空格**的 Windows 账户（如 `C:\Users\John Doe\AppData\Local\eIsland`），设置 → 开机自启 → 选「启用」，重启系统 | 开机后 eIsland 自动启动。**若未启动，说明 auto-launch 注册值缺引号（P0-5）** | 高 |
| A2 | 同 A1，改选「高优先级启动」，重启 | 进程优先级应高于普通进程。**若与「启用」无差别，说明 `--high-priority` 无人解析（P0-7）** | 高 |
| A3 | 在任务管理器 → 启动 → 禁用 eIsland，重启后打开设置页查看自启状态 | UI 应显示「已禁用」。**若仍显示「已启用」，说明未校验注册表真实状态（P2-33）** | 中 |
| A4 | 打开设置 → 快捷键，把「隐藏快捷键」改成非法字符串（如 `Alt+`）后保存并重启应用 | 应提示配置错误或回退默认值。**若程序完全无法启动且无提示，说明 panic 路径（P0-2）** | 高 |
| A5 | 另开一个占用 `Alt+X` 的程序（如某些截图工具），启动 eIsland，在设置页查看「隐藏快捷键」状态 | 应明确提示「注册失败/被占用」。**若 UI 无任何提示，说明静默失败（P1-11）** | 中 |
| A6 | 以**管理员身份**启动 eIsland，再以普通用户身份双击启动 | 应当只存在一个实例。**若出现两个岛，说明单实例被完整性级别绕过（P2-27）** | 中 |
| A7 | 以普通用户启动 eIsland，再以管理员身份双击启动 | 同上 | 中 |
| A8 | 把 eIsland.exe 复制到另一个目录，从该目录启动 | 应当只有第一个实例存活，第二个立即退出并让首个实例显示岛 | 低 |
| A9 | 正常启动后，通过托盘 → 退出；再用任务管理器确认进程已结束 | 进程完全退出，无残留 | 低 |
| A10 | 在未安装 WebView2 运行时的干净虚拟机上安装并启动 | 应有明确提示或自动引导安装。**若无任何反应，说明无兜底（P0-10）** | 高 |

### B. 几何、DPI 与多显示器

| # | 操作步骤 | 预期结果 | 风险 |
| --- | --- | --- | --- |
| B1 | 主屏 100% 缩放，把 `island-scale` 设为 101、102、103、104、106、107，逐一观察岛左右边缘 | 岛四边对齐、无裁切、无透明边。**若出现 1px 缺口或被裁，说明 backing.width 未取整（P1-12）** | 高 |
| B2 | 系统缩放设为 125%、150%、200%，分别设为 scale=50/75/125/150，观察岛位置与圆角 | 岛居中贴顶、圆角完整、宽度高度与设计一致 | 高 |
| B3 | 在 125% 缩放下，把 `island-scale` 设为 125，展开到「设置」态（860×400）再收回 collapse | 收缩动画结束后岛回到 325×53，无残留大裁剪区 | 高 |
| B4 | 双屏：主屏 100%、副屏 150%，在设置里把目标显示器切到副屏 | 岛应出现在副屏顶部居中，尺寸正确。**若尺寸明显偏大/偏小或位置偏移，说明 DPI 基准混用（P2-18）** | 高 |
| B5 | 岛在副屏时，把系统缩放从 150% 改为 125% | 岛应重新定位并保持正确尺寸。**若尺寸错乱，说明 ScaleFactorChanged 只 reclip（P2-19）** | 中 |
| B6 | 副屏放在**主屏左侧**（负坐标），把目标显示器设为副屏 | 岛居中、无 1px 偏移 | 中 |
| B7 | 岛所在显示器为副屏时，**拔掉副屏** | 岛应在 2.5 秒内回到主屏顶部居中 | 中 |
| B8 | 岛在主屏时，**接入**一块新显示器 | 岛保持不动（不应跳屏） | 低 |
| B9 | 把**任务栏移到屏幕顶部**，重启 eIsland | notch 形态应贴屏幕顶边。**若贴在任务栏下方，说明 y 基准用 work_area（P2-21）** | 中 |
| B10 | 把任务栏设为「自动隐藏」，观察 collapse 态位置 | 岛贴屏幕顶边，不随任务栏显隐跳动 | 低 |

### C. 形态动画与裁剪

| # | 操作步骤 | 预期结果 | 风险 |
| --- | --- | --- | --- |
| C1 | 按 `Alt+E` 在 notch ↔ pill 之间**快速连续切换 10 次** | 最终形态正确、位置正确，无残留大裁剪区、无闪烁 | 高 |
| C2 | 按 `Alt+E` 切换后，在动画进行到一半时**立即反向**按 `Alt+E` | 从当前位置平滑折返，不跳变 | 高 |
| C3 | 形态动画进行中，**用鼠标拖动** pill 形态的岛 | 动画继续但位置由用户接管，不与用户拖动打架 | 中 |
| C4 | 形态动画进行中，**拔掉/接入显示器** | 岛最终停在正确显示器，不留在屏幕外 | 中 |
| C5 | 形态动画进行中，让系统**睡眠**再唤醒 | 唤醒后岛停在目标位置，裁剪区正确 | 中 |
| C6 | 展开到「设置」态（860×400）后**不做任何操作**，等待 40 秒 | 裁剪区应收敛到最终尺寸。**若长时间保持大裁剪区，说明 finish_shape 的 pending 早退（P2-25）** | 中 |
| C7 | 在 pill 形态下把 `island-scale` 设为 150，展开所有形态逐一检查圆角 | 圆角半径不超过半高，两端无斜切缺角 | 中 |
| C8 | 动画过程中持续观察岛边缘 | 无白闪、无黑色背景透出（验证 `no_redirection_bitmap` 生效） | 中 |
| C9 | 在远程桌面（mstsc）下使用，观察岛是否正常重绘 | 无残影、无内容不刷新 | 低 |

### D. 自动隐藏与显隐

| # | 操作步骤 | 预期结果 | 风险 |
| --- | --- | --- | --- |
| D1 | 开启「全屏自动隐藏」，用浏览器 F11 全屏播放视频 | 岛自动隐藏；退出全屏后 2.5 秒内恢复 | 高 |
| D2 | 开启「全屏自动隐藏」，在**副屏**放一个全屏壁纸/全屏视频 | 主屏的岛**不应**被隐藏。**若被隐藏，说明跨显示器误判（P2-22）** | 中 |
| D3 | 开启「全屏自动隐藏」，运行一款独占全屏游戏 | 岛应隐藏。**若不隐藏，说明独占全屏漏判** | 中 |
| D4 | 开启「全屏自动隐藏」，打开一个 UWP 应用（如计算器）并最大化 | 岛**不应**隐藏（最大化 ≠ 全屏） | 中 |
| D5 | 开启「全屏自动隐藏」，打开一个 UWP 应用并进入全屏 | 岛应隐藏。**记录实际行为以确认 UWP 判定** | 中 |
| D6 | 在「隐藏进程名单」中填入某程序的 **exe 文件名**（如 `potplayer.exe`），切到该程序 | 岛应隐藏。**若不隐藏，改填该程序的「文件说明」名称再试，以确认 xcap 匹配对象（P0-8）** | 高 |
| D7 | 在「隐藏进程名单」中填入程序的中文显示名（如「微信」），切到该程序 | 岛应隐藏 | 高 |
| D8 | 在「隐藏进程名单」中填入某程序，但该程序在**后台**运行（未获得焦点） | 岛**不应**隐藏 | 中 |
| D9 | 隐藏进程名单非空 + 开启全屏检测，任务管理器观察 eIsland CPU 占用 1 分钟 | CPU 占用应保持低位。**若持续 >3%，说明 2.5 秒双枚举开销过大（P2-23）** | 中 |
| D10 | 按 `Alt+X` 隐藏岛，立刻按 `Alt+X` 显示，快速交替 20 次 | 最终状态正确，无「状态显示隐藏但窗口可见」的不一致 | 中 |
| D11 | 岛显示状态下，通过托盘 → 隐藏岛，同时用脚本快速调用显示 | 最终状态一致，无竞态残留 | 低 |

### E. explorer 重启 / 睡眠 / 锁屏 / 切换用户

| # | 操作步骤 | 预期结果 | 风险 |
| --- | --- | --- | --- |
| E1 | 启动 eIsland，任务管理器结束 `explorer.exe`，再重启 explorer | 托盘图标应自动恢复。**若图标消失且需重启应用，说明无 TaskbarCreated 处理（P0-3）** | 高 |
| E2 | 播放音乐时让系统**睡眠 10 分钟**后唤醒 | 音乐信息与控制应立即可用。**若媒体信息永久空白，说明 SMTC 无重连（P0-4）** | 高 |
| E3 | 播放音乐时**锁屏**（Win+L）再解锁 | 媒体信息应恢复 | 高 |
| E4 | 使用「切换用户」到另一账户再切回 | 岛与媒体功能应恢复正常 | 中 |
| E5 | 睡眠唤醒后，岛的位置、裁剪区、快捷键是否正常 | 全部正常 | 中 |
| E6 | 睡眠唤醒后，显示器拓扑已变化（唤醒后外接屏才连上） | 岛应在 2.5 秒内重定位到正确显示器 | 中 |
| E7 | 睡眠唤醒后，剪贴板 URL 监听、定时提醒是否正常 | 正常（`RunEvent::Resumed` 路径） | 低 |

### F. 置顶与层级

| # | 操作步骤 | 预期结果 | 风险 |
| --- | --- | --- | --- |
| F1 | 岛置顶状态下，打开一个窗口化全屏游戏 | 岛遮挡游戏顶部（记录是否可接受） | 中 |
| F2 | 岛置顶状态下，按 `Alt+Tab` 切换窗口 | 岛**不**出现在 Alt+Tab 列表 | 低 |
| F3 | 打开托盘菜单，同时触发岛从自动隐藏恢复（如切出全屏） | 托盘菜单应保持可见在最上层。**若被岛盖住，说明 raise_main 覆盖（P2-35）** | 中 |
| F4 | 触发 `cli-glow` / `agent-voice-input` 效果窗口 | 效果窗口始终在岛**下方**，不遮挡岛 | 中 |
| F5 | 关闭「始终置顶」后，岛应可被普通窗口遮挡 | 行为正确 | 低 |
| F6 | 打开 standalone 独立窗口 | 出现在任务栏与 Alt+Tab，层级正常 | 低 |

### G. 更新

| # | 操作步骤 | 预期结果 | 风险 |
| --- | --- | --- | --- |
| G1 | 设置 → 关于 → 检查更新 | 应明确提示「签名密钥未配置」。**若显示原始英文错误码或「已是最新」，说明 P0-1 / P1-16** | 高 |
| G2 | 断网后检查更新 | 提示网络失败（可读文案） | 中 |
| G3 | 用本地 HTTP 服务器提供篡改签名的 manifest，检查更新 | 提示校验失败 | 中 |
| G4 | 下载到 90% 时断网 | 提示下载失败，不留残缺缓存 | 中 |
| G5 | 手动把 store 里的 `update-source` 改为 `tencent-cos` 并写入 `https://example.com/x.json`（需登录 PRO），检查更新 | 应被域名白名单拒绝。**若发起请求，说明前端可控 feed（P2-28）** | 中 |
| G6 | 设置环境变量 `EISLAND_TAURI_UPDATE_ESA_URL=https://evil.example/tauri-latest.yml` 后启动并检查更新 | 应忽略或拒绝。**若按该地址请求，说明环境变量覆盖生效（P2-29）** | 中 |
| G7 | 发布一个**更低版本**的 manifest | 应显示「已是最新」，不提供降级安装 | 中 |

### H. 安装 / 卸载

| # | 操作步骤 | 预期结果 | 风险 |
| --- | --- | --- | --- |
| H1 | 安装 v1 → 启动并写入若干设置 → 安装 v2（覆盖升级） | 设置保留，程序正常 | 高 |
| H2 | 开启开机自启后执行**卸载** | 卸载后 `reg query HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Run /v eIsland` 应无结果。**若有残留，说明未清理（P0-6）** | 高 |
| H3 | 卸载后检查 `%APPDATA%\com.pyisland.eisland\eIsland_store` | 数据应保留（默认行为） | 中 |
| H4 | 卸载后检查注册表 `HKCU\...\Uninstall\com.pyisland.eisland` | 应已删除 | 中 |
| H5 | 安装到**含中文**的用户名目录 | 安装、启动、卸载均正常 | 中 |
| H6 | 卸载时程序正在运行 | 应提示并结束进程，不留孤儿文件 | 低 |

### I. 安全

| # | 操作步骤 | 预期结果 | 风险 |
| --- | --- | --- | --- |
| I1 | 在任意窗口的 DevTools 控制台执行 `window.__TAURI__.core.invoke('desktop_ipc',{channel:'app:quit',args:[]})` | 应被拒绝。**若成功退出，说明自定义命令无窗口级授权（P0-9）** | 高 |
| I2 | 在 `tray-menu` 窗口的 DevTools 执行 `invoke('desktop_ipc',{channel:'store:write',args:['island-scale',999]})` | 应被拒绝或被校验拦截 | 高 |
| I3 | 检查响应头/CSP：在 DevTools → Network 查看主页面响应 | 应存在 CSP 头。**若无，说明 `csp: null` 生效（P0-9）** | 高 |
| I4 | 尝试在页面内执行 `eval` 任意脚本 | 记录是否被 CSP 拦截 | 高 |
| I5 | 让页面导航到 `http://127.0.0.1:<port>/`（本机起一个 HTTP 服务） | 应被拒绝。**若导航成功，说明 on_navigation 允许明文 localhost（P1-14）** | 中 |

---

## 附：本次审计未覆盖范围

- 未实际运行任何测试或构建命令（任务要求纯静态走查）。
- 未审计 `features/agent`、`features/music`、`features/mail`、`features/downloads`、`features/extensions`、`features/wallpaper`、`features/capture`、`features/files`、`features/images`、`features/system` 等与 Windows 窗口行为无关的模块。
- NSIS 安装器模板未从源码逐行验证（本机无 `tauri-bundler` 源码），第 8 节结论基于 Tauri 官方文档与内置模板的已知行为。
- 未审计前端 i18n 完整性、UI 交互与性能。
