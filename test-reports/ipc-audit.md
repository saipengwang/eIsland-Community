# eIsland IPC 通道双侧一致性静态审计报告

- 审计对象：`d:\elsland\eIsland`（前端 `src/` + Rust `src-tauri/src/`）
- 审计方式：纯静态分析（PowerShell/正则批量提取 + 逐模块人工核对），未修改任何业务代码
- 审计日期：2026-12-14
- 唯一 IPC 入口：Tauri 命令 `desktop_ipc`（`src-tauri/src/app/mod.rs:72-75` 注册），另有独立命令 `capture_pixels`

---

## 0. 结论速览

| 维度 | 结果 |
| --- | --- |
| 前端唯一 IPC 通道（字面量） | **279** 个（另有 4 个事件通道、5 个 DOM 事件通道、1 个命令名 `desktop_ipc`、1 个独立命令 `capture_pixels`） |
| 前端动态通道 | **7** 处（`TRAY_MENU_CHANNELS.*` ×4、`cliStatusSubscription` 的 `getChannel`、`runtime.invokeBytes(channel)` ×2） |
| Rust 侧精确匹配通道 | **约 314** 个（按模块统计，含跨模块重复声明） |
| Rust 侧前缀/后缀匹配规则 | **11** 条（`ollama:`、`customDirect:`、`codex:`、`claude-code:`、`trae:`、`dsh:`、`download:`、`qishui:`、`music-provider-auth:`、`clipboard:url-`、`window:`+`state_size`） |
| A1 死通道（前端调用、Rust 无匹配） | **0 个**（但 `updater:check/download/install` 因配置缺失必然失败，属功能性死通道） |
| A2 死代码（Rust 接受、前端无调用） | **21 个通道**（含 `extension:*` 整个子系统） |
| A3 前缀遮蔽/歧义 | **4 处**（其中 2 处为确定缺陷） |
| A4 大小写/编码变体风险 | 通道匹配全部大小写敏感、无 trim/normalize；**未发现** `a/../b` 式通道穿越，但**存在 6 处路径参数未做边界校验** |
| 窗口白名单 | 仅校验 `WebviewWindow::label()`；label **不可被前端伪造**；但**绝大多数高危通道没有二次窗口校验** |
| args 反序列化 | 全部为 `Vec<serde_json::Value>` 弱类型 + 手动取值；**未发现** `from_value().unwrap()` 型 panic；有 2 处整数截断/溢出风险 |

---

## 1. 通道双侧清单

### 1.1 前端通道提取方法与覆盖范围

提取规则（正则，覆盖 `src/**` 下 `*.ts/*.tsx/*.js`，排除 `node_modules`）：

1. `desktop.invoke(...)` / `desktop.send(...)` / `invokeBytes(...)` / `tauri.core.invoke(...)` 的**第一个参数字面量**
2. `channel: '...'` 对象字面量（`runtime.ts:125` 的 `app:pick-files`）
3. `subscribeCliStatus(eventChannel, getChannel, cb)` 的**第二个参数**（真正被 invoke 的通道）

调用点分布：

| 文件 | 唯一通道数 | 说明 |
| --- | --- | --- |
| `src/tauri/api.ts` | 266 | 主桥接层，`window.api` 的实现 |
| `src/renderer/capture.js` | 9 | 截图窗口独立入口（`store:read` ×6、`capture-*` ×7、`clipboard:write-text`） |
| `src/tauri/runtime.ts` | 1 | `app:pick-files`（`selectNativeFiles`，`runtime.ts:125`） |
| `src/tauri/bootstrap.ts` | 2 | `window:start-dragging`（:43）、`window:renderer-ready`（:49） |
| `src/renderer/components/hooks/useSplashVideo.ts` | 2 | `splash:video-ended`（:35）、`splash:renderer-ready`（:43） |
| `src/renderer/components/DynamicIslandGuide.tsx` | 1 | `guide:complete`（:56） |
| `src/tauri/cliStatusSubscription.ts` | 动态 | `desktop.invoke(getChannel)`（:50），取值来自 `api.ts` 的 4 个 `subscribeCliStatus` 调用 |

> 计数说明：各文件之间存在重叠（`store:read`、`clipboard:write-text` 同时出现在 `api.ts` 与 `capture.js`），去重后共 **279** 个唯一 IPC 通道；统计时已剔除 1 个测试夹具通道（`store:standalone-window-mac-controls`，`useSettingsSyncEffects.test.ts:153`）。

**动态通道清单（需人工确认取值范围）**：

| 位置 | 表达式 | 实际取值 | 风险 |
| --- | --- | --- | --- |
| `src/tauri/api.ts:1667/1674/1681/1687` | `TRAY_MENU_CHANNELS.mounted/ready/action/close` | `src/shared/trayMenu.ts:61-72` 常量：`tray-menu:mounted` / `tray-menu:ready` / `tray-menu:action` / `tray-menu:close` | 低（常量） |
| `src/tauri/cliStatusSubscription.ts:50` | `getChannel` | `api.ts:1878/1915/1947/1973` 传入 `claude-code:status:get`、`codex:status:get`、`trae:status:get`、`dsh:status:get` | 低（4 个固定值） |
| `src/tauri/runtime.ts:200-201` | `invokeBytes(channel, ...args)` | 来自 `api.ts` 的 3 个调用：`system:screenshot`（:580）、`wallpaper:read-file-buffer`（:798） | 低（固定值） |

**非 IPC 通道（已排除，避免误判）**：

- 事件订阅通道（`desktop.on`）：`claude-code:status-updated`、`codex:status-updated`、`trae:status-updated`、`dsh:status-updated`（`api.ts:1878/1915/1947/1973`）、`agent-voice-input:state`（`api.ts:1034`）、`window:island-position:changed`（`api.ts:264`）、`tray-menu:open`（`api.ts:1658`）、`updater:download-progress`（`api.ts:1698`）
- DOM `CustomEvent` 通道：`music:island-enabled`、`music:lyrics-enabled`、`music:lyrics-translation-enabled`、`music:lyrics-karaoke`（`MusicSettingsSection.tsx:358/379/400/447`）、`video:island-enabled`（`VideoSettingsSection.tsx:85`）
- 测试夹具中的 `channel:` 字面量（`useSettingsSyncEffects.test.ts`、`useIslandStateBridges.test.ts` 等）
- `UserPayment.ts:75` 的 `channel: 'WECHAT' | 'ALIPAY'`（业务字段，非 IPC）

### 1.2 Rust 侧分发顺序（`src-tauri/src/commands/desktop.rs`）

| 顺序 | 判定 | 位置 | 说明 |
| --- | --- | --- | --- |
| 0 | `windowing::LABELS.contains(window.label())` | `desktop.rs:38-40` | 全局窗口白名单，失败返回 `Err("Unknown command sender")` |
| 1 | `capture-ocr` / `capture-ocr-local` / `capture-translate` | `desktop.rs:41-46` | 额外 `source(&window,"capture")` |
| 2 | `updater:startup-auto-check-ready` / `-received` | `desktop.rs:47-52` | 额外 `source(&window,"main")` |
| 3 | `features::agent::handles` | `desktop.rs:53-55` | 6 个前缀 + 4 个精确通道 |
| 4 | `runtime:schedule-wakeup` | `desktop.rs:56-58` | 精确 |
| 5 | `app:start-file-drag` | `desktop.rs:60-62` | 精确 |
| 6 | `island:autostart:get` / `:set` | `desktop.rs:63-68` | 精确 |
| 7 | `commands::services::handle` | `desktop.rs:69-71` | 内部顺序：extensions → updater → images → runtime → mail → downloads → capture_tools → files → system → media → music（`services.rs:38-70`） |
| 8 | `features::settings::handle` | `desktop.rs:72-74` | `rsplit_once(':')` + `definition(base)` + `get/set` |
| 9 | `windowing::shortcuts::handle` | `desktop.rs:75-77` | `hotkey:suspend/resume` + `rsplit_once(':')` + SHORTCUTS 白名单 |
| 10 | `debug::handles` | `desktop.rs:78-81` | **仅 `#[cfg(debug_assertions)]`** |
| 11 | `window::handles` | `desktop.rs:82-84` | `window:` + `state_size()` 动态判定 + 24 个精确通道 |
| 12 | `window_settings::handles` | `desktop.rs:85-87` | 13 个精确通道 |
| 13 | `tray::handles` | `desktop.rs:88-90` | 4 个精确通道 |
| 14 | `capture::handles` | `desktop.rs:91-93` | 6 个精确通道 |
| 15 | `storage::handles` | `desktop.rs:94-96` | 3 个精确通道 |
| 16 | `lifecycle::handles` | `desktop.rs:97-99` | 10 个精确通道 |
| 兜底 | `Err(format!("Unknown native desktop operation: {channel}"))` | `desktop.rs:100` | **回显完整 channel** |

### 1.3 前端通道 → Rust 匹配位置映射表

> 行号格式：`文件:行`。Rust 位置指**首个命中**的判定点（按 1.2 的分发顺序）。

#### `agent` / `agent-usage` / `agent-voice-input`（6）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `agent:local-tool:execute` | `api.ts:334` | `features/agent/mod.rs:65`（handles）/ `:140`（handle） |
| `agent-usage:snapshot:get` | `api.ts:1977` | `features/agent/mod.rs:66` / `:141` |
| `agent-usage:mimo:balance` | `api.ts:1987` | `features/agent/mod.rs:68` / `:142` |
| `agent-usage:deepseek:balance` | `api.ts:1982` | `features/agent/mod.rs:67` / `:143` |
| `agent-voice-input-hotkey:get` | `api.ts:1018` | `features/windowing/shortcuts.rs:41`（SHORTCUTS）+ `:70-85` |
| `agent-voice-input-hotkey:set` | `api.ts:1024` | 同上 + `shortcuts.rs:86-126` |

#### `alarm` / `album` / `app`（25）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `alarm:set-enabled` | `api.ts:870` | `features/runtime/mod.rs:230` / `:245` |
| `album:load-thumbnail` | `api.ts:769` | `features/files/mod.rs:56` / `:232` / `:465` |
| `album:media-info` | `api.ts:775` | `features/files/mod.rs:57` / `:233` / `:476` |
| `app:pick-files` | `runtime.ts:125` | `features/files/mod.rs:35` / `:92` |
| `app:pick-local-search-directory` | `api.ts:299` | `features/files/mod.rs:36` / `:100` |
| `app:pick-skill-file` | `api.ts:304` | `features/files/mod.rs:37` / `:106` |
| `app:pick-feedback-screenshot-file` | `api.ts:294` | `features/files/mod.rs:38` / `:107` |
| `app:pick-feedback-log-file` | `api.ts:289` | `features/files/mod.rs:39` / `:108` |
| `app:pick-file-for-hash` | `api.ts:677` | `features/files/mod.rs:40` / `:109` |
| `app:read-text-file` | `api.ts:310` | `features/files/mod.rs:41` / `:226` / `:416` |
| `app:save-text-file` | `api.ts:316` | `features/files/mod.rs:42` / `:155` |
| `app:search-local-files` | `api.ts:328` | `features/files/mod.rs:43` / `:435` |
| `app:clear-logs-cache` | `api.ts:430` | `features/files/mod.rs:44` / `:500` |
| `app:get-file-icon` | `api.ts:642` | `features/files/mod.rs:45` / `:228` / `:518` |
| `app:open-file` | `api.ts:648` | `features/files/mod.rs:46` / `:423` |
| `app:open-in-explorer` | `api.ts:654` | `features/files/mod.rs:47` / `:429` |
| `app:save-image-as` | `api.ts:728` | `features/files/mod.rs:48` / `:155-211` |
| `app:resolve-shortcut` | `api.ts:734` | `features/files/mod.rs:49` / `:229` / `:519` |
| `app:compute-file-hash` | `api.ts:684` | `features/files/mod.rs:50` / `:227` / `:440` |
| `app:start-file-drag` | `api.ts:660` | `commands/desktop.rs:60` → `features/files/mod.rs:250` |
| `app:quit` | `api.ts:273` | `commands/lifecycle.rs:39` / `:87`（**无 source 校验**） |
| `app:restart` | `api.ts:279` | `commands/lifecycle.rs:40` / `:88`（**无 source 校验**） |
| `app:open-logs-folder` | `api.ts:284` | `commands/lifecycle.rs:42` / `:90` |
| `app:open-standalone-window` | `api.ts:453` | `commands/window.rs:55` / `:190` |
| `app:close-standalone-window` | `api.ts:458` | `commands/window.rs:56` / `:194` |

#### `capture-*`（7）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `capture-frame-rendered` | `capture.js:883` | `commands/capture.rs:44` / `:64`（`source("capture")`） |
| `capture-cancel` | `capture.js:892/1261/1267/1278` | `commands/capture.rs:45` / `:68`（`source("capture")`） |
| `capture-complete` | `capture.js:1129/1283` | `commands/capture.rs:46` / `:72`（`source("capture")`） |
| `capture-save` | `capture.js:1257` | `commands/capture.rs:47` / `:72`（`source("capture")`） |
| `capture-ocr` | `capture.js:1153` | `desktop.rs:41-46`（`source("capture")`）+ `features/capture/tools.rs:338` |
| `capture-ocr-local` | `capture.js:1147` | 同上 |
| `capture-translate` | `capture.js:1224` | 同上 |

> 另有独立命令 `capture_pixels`（`capture.js:871` → `commands/capture.rs:31-37`，`source(&window,"capture")`）。

#### `claude-code` / `codex` / `trae` / `dsh`（25）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `claude-code:status:get` | `api.ts:1850`、`:1878` | `agent/mod.rs:60` → `status.rs:1060` |
| `claude-code:events:clear` | `api.ts:1862` | `status.rs:1122` |
| `claude-code:sessions:delete` | `api.ts:1867` | `status.rs:1122` |
| `claude-code:event:detail` | `api.ts:1846` | `status.rs:1249` |
| `claude-code:permission:resolve` | `api.ts:1873` | `status.rs:1217` |
| `claude-code:hook:install` | `api.ts:1854` | `status.rs:1114`（**无 provider 守卫**） |
| `claude-code:hook:uninstall` | `api.ts:1858` | `status.rs:1114`（**无 provider 守卫**） |
| `codex:status:get` | `api.ts:1888`、`:1915` | `agent/mod.rs:59` → `status.rs:1060` |
| `codex:monitor:enable` / `:disable` | `api.ts:1892` / `:1896` | `status.rs:1061`（`provider == "codex"`） |
| `codex:hook:set` | `api.ts:1901` | `status.rs:1102`（`provider == "codex"`） |
| `codex:events:clear` / `sessions:delete` / `event:detail` | `api.ts:1905` / `:1910` / `:1884` | `status.rs:1122` / `:1249` |
| `trae:status:get` | `api.ts:1925`、`:1947` | `agent/mod.rs:61` → `status.rs:1060` |
| `trae:monitor:enable` / `:disable` | `api.ts:1929` / `:1933` | `status.rs:1072`（`provider == "trae"`） |
| `trae:events:clear` / `sessions:delete` / `event:detail` | `api.ts:1937` / `:1942` / `:1921` | `status.rs:1122` / `:1249` |
| `dsh:status:get` | `api.ts:1951`、`:1973` | `agent/mod.rs:62` → `status.rs:1060` |
| `dsh:monitor:enable` / `:disable` | `api.ts:1955` / `:1959` | `status.rs:1087`（`provider == "dsh"`） |
| `dsh:events:clear` / `sessions:delete` | `api.ts:1963` / `:1968` | `status.rs:1122` |

#### `cli-glow` / `clipboard`（12）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `cli-glow:show` / `cli-glow:hide` | `api.ts:1042` / `:1046` | `commands/window.rs:57-58` / `:200-204` |
| `clipboard:read-text` | `api.ts:1496` | `features/runtime/mod.rs:230` / `:234` |
| `clipboard:write-text` | `api.ts:1502`、`capture.js:1179` | `commands/lifecycle.rs:38` / `:81` |
| `clipboard:open-url` | `api.ts:1798` | `commands/lifecycle.rs:43` / `:94`（仅 http/https） |
| `clipboard:url-monitor:get` / `:set` | `api.ts:1507` / `:1513` | `runtime/mod.rs:229`（前缀）+ `:272`（base）+ `:275/:289` |
| `clipboard:url-detect-mode:get` / `:set` | `api.ts:1518` / `:1524` | `runtime/mod.rs:229` + `:271` + `:275/:303` |
| `clipboard:url-blacklist:get` / `:set` / `:add-domain` | `api.ts:1529` / `:1535` / `:1541` | `runtime/mod.rs:229` + `:270` + `:275/:278/:291` |

#### `customDirect` / `ollama`（7）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `ollama:ping` | `api.ts:340` | `agent/mod.rs:57`（前缀）+ `:146` |
| `ollama:models` | `api.ts:346` | `agent/mod.rs:57` + `:151` |
| `ollama:detectBaseUrl` | `api.ts:351` | `agent/mod.rs:57` + `:156` |
| `ollama:chat:start` / `:abort` | `api.ts:361` / `:367` | `agent/mod.rs:57` + `:182` / `:169` |
| `customDirect:chat:start` / `:abort` | `api.ts:398` / `:404` | `agent/mod.rs:58` + `:182` / `:169` |

#### `dialog` / `download` / `font` / `format-factory` / `guide`（15）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `dialog:open-image` / `:open-video` / `:open-font` | `api.ts:740` / `:745` / `:750` | `features/files/mod.rs:51-53` / `:110-147` |
| `font:read-file` | `api.ts:756` | `features/files/mod.rs:54` / `:230` / `:441` |
| `download:start` | `api.ts:1570` | `features/downloads/mod.rs:128`（前缀）+ `:161` |
| `download:pause` / `:resume` / `:cancel` / `:remove` | `api.ts:1580/1585/1575/1590` | `downloads/mod.rs:190` / `:165` / `:190` |
| `download:list` | `api.ts:1594` | `downloads/mod.rs:143` |
| `download:pick-save-path` | `api.ts:1599` | `downloads/mod.rs:138`（`safe_name` 过滤） |
| `download:get-default-dir` | `api.ts:1603` | `downloads/mod.rs:134` |
| `format-factory:pick-video` / `:extract-track` | `api.ts:804` / `:810` | `features/files/mod.rs:61-62` / `:113` / `:212` |
| `guide:complete` | `DynamicIslandGuide.tsx:56` | `commands/lifecycle.rs:36` / `:72`（`source("guide")`） |
| `guide:reset` | `api.ts:1648` | `commands/lifecycle.rs:37` / `:77`（**无 source 校验**） |

#### `hide-process-list` / `hotkey` / `*-hotkey`（22）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `hide-process-list:get` / `:set` | `api.ts:1327` / `:1332` | `commands/window_settings.rs:36-37` / `:61` / `:69` |
| `hide-process-list:auto-hide-fullscreen:get` / `:set` | `api.ts:1336` / `:1341` | `window_settings.rs:38-39` / `:81` / `:89` |
| `hotkey:get` / `:set` | `api.ts:876` / `:882` | `windowing/shortcuts.rs:70-85` / `:86-126`（base `hotkey` → `hide-hotkey`） |
| `hotkey:suspend` / `:resume` | `api.ts:887` / `:892` | `shortcuts.rs:60` / `:66` |
| `quit-hotkey:get/:set` | `api.ts:897/903` | `shortcuts.rs:37`（SHORTCUTS） |
| `screenshot-hotkey:get/:set` | `api.ts:908/914` | `shortcuts.rs:39`（macOS 走 `:55-56` 早退） |
| `next-song-hotkey:get/:set` | `api.ts:919/925` | `shortcuts.rs:48` |
| `play-pause-song-hotkey:get/:set` | `api.ts:930/936` | `shortcuts.rs:49` |
| `reset-position-hotkey:get/:set` | `api.ts:941/947` | `shortcuts.rs:42` |
| `toggle-tray-hotkey:get/:set` | `api.ts:952/958` | `shortcuts.rs:45` |
| `show-settings-window-hotkey:get/:set` | `api.ts:963/969` | `shortcuts.rs:43` |
| `open-clipboard-history-hotkey:get/:set` | `api.ts:974/980` | `shortcuts.rs:47` |
| `toggle-passthrough-hotkey:get/:set` | `api.ts:985/991` | `shortcuts.rs:44` |
| `toggle-ui-lock-hotkey:get/:set` | `api.ts:996/1002` | `shortcuts.rs:46` |
| `toggle-shape-mode-hotkey:get/:set` | `api.ts:1007/1013` | `shortcuts.rs:40` |

#### `image-compression` / `island`（27）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `image-compression:pick-images` / `:pick-output-dir` | `api.ts:689` / `:694` | `features/files/mod.rs:67-68` / `:92` / `:100` |
| `image-compression:start` / `:list` / `:remove` | `api.ts:700` / `:704` / `:709` | `features/images/mod.rs:42` / `:97` / `:85` / `:86` |
| `island:autostart:get` / `:set` | `api.ts:1546` / `:1552` | `commands/desktop.rs:63-68` → `features/settings/autostart.rs:95-124` |
| `island:opacity:get/:set` | `api.ts:1386/1392` | `features/settings/mod.rs:33` + `:73-101` |
| `island:expand-mouseleave-idle:get/:set` | `api.ts:1397/1403` | `settings/mod.rs:34` |
| `island:maxexpand-mouseleave-idle:get/:set` | `api.ts:1408/1414` | `settings/mod.rs:35` |
| `island:maxexpand-blur-idle:get/:set` | `api.ts:1430/1436` | `settings/mod.rs:36` |
| `island:idle-click-expand:get/:set` | `api.ts:1419/1425` | `settings/mod.rs:37` |
| `island:spring-animation:get/:set` | `api.ts:1441/1447` | `settings/mod.rs:38` |
| `island:animation-speed:get/:set` | `api.ts:1452/1458` | `settings/mod.rs:39` |
| `island:nav-order:get/:set` | `api.ts:1557/1563` | `settings/mod.rs:40` |
| `island:scale:get/:set` | `api.ts:1463/1469` | `commands/window_settings.rs:45-46` / `:155` / `:156` |
| `island:shape-mode:get/:set` | `api.ts:1474/1480` | `commands/window_settings.rs:47-48` / `:167` / `:170` |

#### `log` / `mail` / `media`（14）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `log:write` | `api.ts:1068` | `features/files/mod.rs:69` / `:505` |
| `mail:inbox:list` / `mail:message:get` | `api.ts:835` / `:829` | `features/mail/mod.rs:481` / `:483` |
| `media:current-info:get` | `api.ts:506` | `features/media/mod.rs:364` / `:387` |
| `media:play-pause` / `:next` / `:prev` | `api.ts:464/469/474` | `media/mod.rs:365-367` / `:518-520` |
| `media:seek` | `api.ts:480` | `media/mod.rs:368` / `:508` |
| `media:get-volume` / `:set-volume` | `api.ts:485` / `:491` | `features/system/hardware.rs:184-185` / `:193` / `:196` |
| `media:get-muted` / `:toggle-muted` | `api.ts:496` / `:501` | `hardware.rs:182-183` / `:199-207` |
| `media:accept-source-switch` / `:reject-source-switch` | `api.ts:1358` / `:1362` | `media/mod.rs:370-371` / `:494` |

#### `music` / `music-provider-auth`（27）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `music:detect-source-app-id` | `api.ts:1301` | `features/media/mod.rs:372` / `:389` |
| `music:whitelist:get` / `:set` | `api.ts:1075` / `:1081` | `media/mod.rs:373-374` / `:409` / `:410` |
| `music:lyrics-source:get/:set` | `api.ts:1193/1199` | `features/music/mod.rs:68`（`setting`）+ `:137-167` |
| `music:provider-mode:get/:set` | `api.ts:1203/1208` | `music/mod.rs:69` |
| `music:lyrics-enabled:get/:set` | `api.ts:1213/1219` | `music/mod.rs:70` |
| `music:lyrics-translation-enabled:get/:set` | `api.ts:1235/1241` | `music/mod.rs:71` |
| `music:lyrics-karaoke:get/:set` | `api.ts:1246/1252` | `music/mod.rs:72` |
| `music:lyrics-clock:get/:set` | `api.ts:1257/1263` | `music/mod.rs:73` |
| `music:lyrics-calibrate-enabled:get/:set` | `api.ts:1268/1274` | `music/mod.rs:74` |
| `music:lyrics-calibrate-delay:get/:set` | `api.ts:1279/1285` | `music/mod.rs:75` |
| `music:smtc-unsubscribe-ms:get/:set` | `api.ts:1290/1296` | `music/mod.rs:76` |
| `music:island-enabled:get/:set` | `api.ts:1224/1230` | `music/mod.rs:77` |
| `music-provider-auth:status` / `:create-qr` / `:check-qr` / `:clear` | `api.ts:1087/1093/1100/1106` | `music/mod.rs:59`（前缀）→ `features/music/auth.rs:224/252-265/231` |

#### `net` / `qishui` / `runtime` / `settings` / `smtc` / `splash` / `store`（25）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `net:fetch` | `api.ts:818` | `features/music/mod.rs:57` / `:134` → `music/network.rs:27` |
| `qishui:status` | `api.ts:1110` | `music/mod.rs:58`（前缀）→ `music/business.rs:706` |
| `qishui:search` / `:feed` / `:playlists` / `:playlist-tracks` | `api.ts:1116/1121/1125/1131` | `business.rs:715/716/717/718` |
| `qishui:lyrics` / `:song-url` / `:comments` / `:create-comment` | `api.ts:1136/1142/1148/1154` | `business.rs:733/741/750/756` |
| `qishui:check-liked` / `:like` / `:collect-playlist` / `:collect-album` / `:recent-play` / `:add-song` | `api.ts:1159/1165/1171/1177/1188/1183` | `business.rs:770/788/789/790/791/827` |
| `runtime:schedule-wakeup` | `api.ts:843` | `commands/desktop.rs:56` → `features/runtime/mod.rs:schedule` |
| `settings:preview` | `api.ts:1380` | `commands/window_settings.rs:40` / `:98-113` |
| `smtc:get-timestamp` | `api.ts:1307` | `features/media/mod.rs:369` / `:388` |
| `splash:renderer-ready` / `splash:video-ended` | `useSplashVideo.ts:43` / `:35` | `commands/lifecycle.rs:34-35` / `:55` / `:60`（`source("splash")`） |
| `store:read` | `api.ts:849`、`capture.js:230/242/1149/1214/1219/1220` | `commands/storage.rs:34` / `:47` |
| `store:write` | `api.ts:856` | `commands/storage.rs:34` / `:48` |
| `store:compare-and-swap` | `api.ts:864` | `commands/storage.rs:34` / `:48` / `:58` |

#### `system` / `theme`（14）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `system:volume:get` / `:set` | `api.ts:608` / `:614` | `features/system/hardware.rs:178-179` / `:208-230` |
| `system:brightness:get` / `:set` | `api.ts:597` / `:603` | `hardware.rs:180-181` / `:208-230` |
| `system:open-task-manager` | `api.ts:591` | `features/system/mod.rs:42` / `:83` |
| `system:running-processes:get` / `:with-icons:get` | `api.ts:1311` / `:1315` | `system/mod.rs:43-44` / `:195` |
| `system:open-windows:with-icons:get` | `api.ts:1319` | `system/mod.rs:45` / `:161` |
| `system:focused-window:get` | `api.ts:1323` | `system/mod.rs:46` / `:161-164` |
| `system:performance-snapshot:get` | `api.ts:626` | `system/mod.rs:47` / `:51` / `:95` |
| `system:screenshot` | `api.ts:580`（`invokeBytes`） | `commands/capture.rs:43` / `:63` |
| `system:screenshot:region:start` | `api.ts:585` | `commands/capture.rs:42` / `:59` |
| `theme:mode:get` / `:set` | `api.ts:1367` / `:1373` | `features/settings/mod.rs:32` + `:73-101` |

#### `updater` / `video` / `wallpaper`（18）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `updater:check` | `api.ts:1626` | `features/updater/mod.rs:72` / `:180`（**pubkey 为空 → 必然失败**） |
| `updater:download` | `api.ts:1633` | `updater/mod.rs:73` / `:227` |
| `updater:install` | `api.ts:1638` | `updater/mod.rs:74` / `:256` |
| `updater:version` | `api.ts:1643` | `updater/mod.rs:75` / `:166`（`commands/lifecycle.rs:41` 为**死分支**） |
| `updater:startup-auto-check-ready` / `-received` | `api.ts:1765` / `:1757` | `desktop.rs:47-52`（`source("main")`）+ `updater/mod.rs:76-77` / `:167` / `:173` |
| `video:current-info:get` / `:play-pause` / `:detect-processes` | `api.ts:528/547/552` | `features/media/mod.rs:375-377` / `:445-447` |
| `video:whitelist:get` / `:set` | `api.ts:557` / `:563` | `media/mod.rs:378-379` / `:448` / `:449` |
| `video:island-enabled:get` / `:set` | `api.ts:568` / `:574` | `media/mod.rs:380-381` / `:475` / `:481` |
| `wallpaper:load-file` | `api.ts:763`（两处） | `features/files/mod.rs:55` / `:231` / `:442` |
| `wallpaper:read-file-buffer` | `api.ts:798`（`invokeBytes`） | `files/mod.rs:59` / `:234` / `:481`（**有 canonicalize + starts_with 校验**） |
| `wallpaper:clear-cache` | `api.ts:780` | `files/mod.rs:58` / `:496` |
| `wallpaper:system:set` | `api.ts:786` | `files/mod.rs:60` / `:215` / `:520` |
| `wallpaper:video:cover` | `api.ts:792` | `files/mod.rs:65` / `:218` → `features/wallpaper/video.rs:233` |

#### `window`（27）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `window:renderer-ready` | `bootstrap.ts:49` | `commands/window.rs:38` / `:80`（按 label 分支） |
| `window:start-dragging` | `bootstrap.ts:43` | `window.rs:50` / `:168`（**无 source 校验**） |
| `window:transition:begin` / `:complete` | `api.ts:126` / `:133` | `window.rs:39-40` / `:100` / `:114`（`source("main")`） |
| `window:enable-mouse-passthrough` / `:disable-mouse-passthrough` | `api.ts:112` / `:119` | `window.rs:41-42` / `:126`（`source("main")`） |
| `window:expand` / `:expand-notification` / `:expand-lyrics` / `:expand-lyrics-translation` / `:expand-full` / `:expand-settings` / `:collapse` | `api.ts:141/149/157/165/173/181/189` | `window.rs:33-35`（`strip_prefix("window:")` + `shared/geometry.rs:50-70 state_size`）+ `window.rs:72-78`（`source("main")`） |
| `window:move-delta` / `:start-pill-drag` | `api.ts:197` / `:205` | `window.rs:46-47` / `:154`（`source("main")` + 100000 边界） |
| `window:hide` | `api.ts:211` | `window.rs:48` / `:166`（**无 source 校验**） |
| `window:get-bounds` / `:get-mouse-position` / `:get-mouse-window-state` | `api.ts:227/217/222` | `window.rs:43-45` / `:145` / `:148` / `:149` |
| `window:island-displays:list` | `api.ts:232` | `window.rs:54` / `:180` |
| `window:island-display:get` / `:set` | `api.ts:237` / `:243` | `commands/window_settings.rs:41-42` / `:115` / `:118` |
| `window:island-position:get` / `:set` | `api.ts:248` / `:254` | `window_settings.rs:43-44` / `:135` / `:138` |
| `window:minimize` / `:maximize` / `:close` | `api.ts:435/441/447` | `window.rs:51-53` / `:169` / `:170`（`maximize` 限 `standalone`）/ `:179` |

#### `tray-menu`（4，动态常量）

| 前端通道 | 前端位置 | Rust 匹配位置 |
| --- | --- | --- |
| `tray-menu:mounted` | `api.ts:1667`（`TRAY_MENU_CHANNELS.mounted`） | `commands/tray.rs:34` / `:46`（`source("tray-menu")`） |
| `tray-menu:ready` | `api.ts:1674` | `tray.rs:34` / `:51`（高度 1..10000 校验） |
| `tray-menu:action` | `api.ts:1681` | `tray.rs:34` / `:63` |
| `tray-menu:close` | `api.ts:1687` | `tray.rs:34` / `:59` |

### 1.4 Rust 侧可接受通道全集（按模块）

#### 精确匹配（`matches!` / `==` / `match`）

| 模块（文件） | 通道 | 判定位置 |
| --- | --- | --- |
| `commands/desktop.rs` | `capture-ocr`、`capture-ocr-local`、`capture-translate`、`updater:startup-auto-check-ready`、`updater:startup-auto-check-received`、`runtime:schedule-wakeup`、`app:start-file-drag`、`island:autostart:get`、`island:autostart:set` | `:41-46`、`:47-52`、`:56`、`:60`、`:63-68` |
| `features/agent/mod.rs` | `agent:local-tool:execute`、`agent-usage:snapshot:get`、`agent-usage:mimo:balance`、`agent-usage:deepseek:balance`、`ollama:ping`、`ollama:models`、`ollama:detectBaseUrl`、`ollama:chat:start`、`ollama:chat:abort`、`customDirect:chat:start`、`customDirect:chat:abort` | `:63-69`、`:139-241` |
| `features/agent/status.rs` | `status:get`、`monitor:enable`、`monitor:disable`、`hook:set`、`hook:install`、`hook:uninstall`、`events:clear`、`sessions:delete`、`permission:resolve`、`event:detail`（× 4 个 provider 前缀） | `:1059-1261` |
| `features/extensions/mod.rs` | `extension:list`、`extension:install`、`extension:uninstall` | `:252-256` |
| `features/updater/mod.rs` | `updater:check`、`updater:download`、`updater:install`、`updater:version`、`updater:startup-auto-check-ready`、`updater:startup-auto-check-received` | `:69-79`、`:165-271` |
| `features/images/mod.rs` | `image-compression:start`、`image-compression:list`、`image-compression:remove` | `:39-44`、`:82-97` |
| `features/runtime/mod.rs` | `clipboard:read-text`、`alarm:set-enabled`（+ 3 个 base × `get/set/add-domain`） | `:228-231`、`:232-325` |
| `features/mail/mod.rs` | `mail:inbox:list`、`mail:message:get` | `:480-482` |
| `features/downloads/mod.rs` | `download:get-default-dir`、`download:pick-save-path`、`download:list`、`download:get`、`download:start`、`download:resume`、`download:pause`、`download:cancel`、`download:remove` | `:127-129`、`:133-219` |
| `features/capture/tools.rs` | `capture-ocr`、`capture-ocr-local`、`capture-translate` | `:335-340` |
| `features/files/mod.rs` | 35 个（`app:*` 16、`dialog:*` 3、`font:read-file`、`wallpaper:*` 6、`album:*` 2、`format-factory:*` 2、`image-compression:pick-*` 2、`log:write`） | `:32-71`、`:91-247`、`:414-523` |
| `features/system/mod.rs` + `hardware.rs` | `system:volume:get/set`、`system:brightness:get/set`、`media:get-muted`、`media:toggle-muted`、`media:get-volume`、`media:set-volume`、`system:open-task-manager`、`system:running-processes:get`、`system:running-processes:with-icons:get`、`system:open-windows:with-icons:get`、`system:focused-window:get`、`system:performance-snapshot:get` | `system/mod.rs:38-49`；`hardware.rs:175-187` |
| `features/media/mod.rs` | 18 个（`media:*` 8、`smtc:get-timestamp`、`music:detect-source-app-id`、`music:whitelist:get/set`、`video:*` 6） | `:361-383`、`:384-520` |
| `features/music/mod.rs` + `business.rs` + `auth.rs` | `net:fetch`、`qishui:*` 15、`music-provider-auth:*` 4、10 个 `music:*:get/set` | `music/mod.rs:56-80`、`:133-173`；`business.rs:698-839`；`auth.rs:215-257` |
| `features/settings/mod.rs` | 9 个 base × `get/set`（`theme:mode`、`island:opacity`、`island:expand-mouseleave-idle`、`island:maxexpand-mouseleave-idle`、`island:maxexpand-blur-idle`、`island:idle-click-expand`、`island:spring-animation`、`island:animation-speed`、`island:nav-order`） | `:30-43`、`:73-102` |
| `features/windowing/shortcuts.rs` | `hotkey:suspend`、`hotkey:resume`、13 个快捷键 key × `get/set` | `:35-50`、`:52-130` |
| `commands/debug.rs`（仅 debug） | `debug:system-services`、`debug:transparency-underlay`、`debug:transparency-sample`、`debug:windows`、`debug:open-window` | `:31-40`、`:49-139` |
| `commands/window.rs` | 24 个精确 + 7 个 `state_size` 模式 | `:32-62`、`:79-205` |
| `commands/window_settings.rs` | 13 个精确 | `:33-50`、`:60-175` |
| `commands/tray.rs` | `tray-menu:mounted`、`tray-menu:ready`、`tray-menu:close`、`tray-menu:action` | `:31-36`、`:45-69` |
| `commands/capture.rs` | `system:screenshot:region:start`、`system:screenshot`、`capture-frame-rendered`、`capture-cancel`、`capture-complete`、`capture-save` | `:39-49`、`:58-84` |
| `commands/storage.rs` | `store:read`、`store:write`、`store:compare-and-swap` | `:31-36`、`:46-78` |
| `commands/lifecycle.rs` | `splash:renderer-ready`、`splash:video-ended`、`guide:complete`、`guide:reset`、`clipboard:write-text`、`app:quit`、`app:restart`、`updater:version`、`app:open-logs-folder`、`clipboard:open-url` | `:31-45`、`:54-105` |

#### 前缀 / 后缀 / 动态匹配

| 规则 | 位置 | 匹配语义 | 未知后缀行为 |
| --- | --- | --- | --- |
| `channel.starts_with("ollama:")` | `features/agent/mod.rs:57` | 前缀 | `Err("Unknown native agent operation")`（`:242`） |
| `channel.starts_with("customDirect:")` | `agent/mod.rs:58` | 前缀 | 同上 |
| `channel.starts_with("codex:" / "claude-code:" / "trae:" / "dsh:")` | `agent/mod.rs:59-62`、`:132-135` | 前缀 → `status::handle`（`operation = split_once(':')` 后的部分） | `Err("Unknown CLI status operation")`（`status.rs:1261`） |
| `channel.starts_with("download:")` | `features/downloads/mod.rs:128` | 前缀 | `Err("Unknown download operation")`（`:218`） |
| `channel.starts_with("qishui:")` | `features/music/mod.rs:58` | 前缀 | `Err("Unsupported music operation")`（`business.rs:838`） |
| `channel.starts_with("music-provider-auth:")` | `features/music/mod.rs:59`、`:169` | 前缀 | `Err("Unsupported provider authentication operation")`（`auth.rs:256`） |
| `channel.starts_with("clipboard:url-")` | `features/runtime/mod.rs:229` | 前缀 + `rsplit_once(':')` base 白名单 | `Err("Unknown clipboard preference")`（`:273`） |
| `channel.strip_prefix("window:")` + `state_size(mode)` | `commands/window.rs:33-35`、`:72-78` | 前缀 + 模式白名单（`shared/geometry.rs:50-70`） | `state_size` 返回 `None` → 不匹配 |
| `channel.rsplit_once(':')` + `definition(base)` | `features/settings/mod.rs:74-79` | 后缀 `get`/`set` + base 白名单 | `Ok(None)` → 继续分发 |
| `channel.rsplit_once(':')` + SHORTCUTS key | `features/windowing/shortcuts.rs:70-76` | 后缀 `get`/`set` + key 白名单 | `Ok(None)` → 继续分发 |
| `channel.strip_suffix(":get"/":set")` + base 白名单 | `features/music/mod.rs:63-80` | 后缀 + base 白名单 | `None` → 继续分发 |

---

## 2. 四类 diff 结果

### A1 前端调用但 Rust 无任何匹配（死通道）

**结果：0 个。** 279 个前端字面量通道全部能在 Rust 侧找到匹配判定点（见 1.3 映射表）。

**但存在 1 组功能性死通道（配置缺失导致必然失败）**：

| 通道 | 证据 | 说明 |
| --- | --- | --- |
| `updater:check` / `updater:download` / `updater:install` | `src-tauri/tauri.conf.json:43` `"pubkey": ""`；`features/updater/mod.rs:117-126` | `check_feed()` 在 `key.trim().is_empty()` 时直接 `Err("NATIVE_UPDATE_SIGNING_KEY_NOT_CONFIGURED")`。前端 `api.ts:1626/1633/1638` 的三个调用在当前配置下**永远失败**；`updater:download` 依赖 `check()`（`:231`），`updater:install` 依赖 `state.downloaded`（`:258-263`，未下载则 `NATIVE_UPDATE_NOT_DOWNLOADED`）。**确定缺陷（配置）** |

### A2 Rust 接受但前端无调用（死代码 / 遗留）

| # | 通道 | Rust 位置 | 说明 | 判定 |
| --- | --- | --- | --- | --- |
| 1 | `window:show` | `commands/window.rs:49`、`:167` | 前端只调用 `window:hide`；`show_main` 由 Rust 内部路径使用，IPC 侧无调用 | 建议改进（死分支） |
| 2 | `extension:list` | `features/extensions/mod.rs:255`、`:260` | 整个扩展子系统前端零调用 | 确定缺陷（死代码，含下载/安装/解压面） |
| 3 | `extension:install` | `extensions/mod.rs:255`、`:272` | 同上；`install()` 会下载并解压 zip（`archive.rs`） | 确定缺陷 |
| 4 | `extension:uninstall` | `extensions/mod.rs:255`、`:282-291` | 同上；`removable(id)` 有 id 白名单 | 确定缺陷 |
| 5 | `download:get` | `features/downloads/mod.rs:154` | 前端只用 `download:list` | 建议改进 |
| 6 | `wallpaper:video:probe` | `features/files/mod.rs:63`、`:216` | 前端只调用 `wallpaper:video:cover` | 建议改进 |
| 7 | `wallpaper:video:prepare` | `files/mod.rs:64`、`:217` | 同上；`video.rs:218` 会触发 ffmpeg 转码 | 建议改进 |
| 8 | `wallpaper:video:clear-cache` | `files/mod.rs:66`、`:219` | 同上 | 建议改进 |
| 9 | `agent-voice-input:show` | `commands/window.rs:59`、`:205` | 前端只订阅 `agent-voice-input:state` 事件；show/hide 由 Rust 快捷键动作内部触发 | 建议改进 |
| 10 | `agent-voice-input:hide` | `commands/window.rs:60`、`:205` | 同上 | 建议改进 |
| 11-15 | `debug:system-services`、`debug:transparency-underlay`、`debug:transparency-sample`、`debug:windows`、`debug:open-window` | `commands/debug.rs:34-38` | 仅 `#[cfg(debug_assertions)]` 可达（`desktop.rs:78`），前端无调用 | 建议改进（调试通道，注意 `debug:open-window` 可创建窗口） |
| 16-17 | `hide-hotkey:get` / `hide-hotkey:set` | `features/windowing/shortcuts.rs:70-76`（base 命中 SHORTCUTS 的 `hide-hotkey`） | 前端使用别名 `hotkey:get` / `hotkey:set`（`shortcuts.rs:71-75` 把 base `hotkey` 映射为 `hide-hotkey`） | 建议改进（语义别名，易误用） |
| 18-19 | `clipboard:url-monitor:add-domain`、`clipboard:url-detect-mode:add-domain` | `features/runtime/mod.rs:278-288` | `add-domain` 分支**未校验 base**，见 A3-2 | 确定缺陷 |
| 20-25 | `codex:hook:install`、`codex:hook:uninstall`、`trae:hook:install`、`trae:hook:uninstall`、`dsh:hook:install`、`dsh:hook:uninstall` | `features/agent/status.rs:1114-1121` | `hook:install/uninstall` **无 provider 守卫**，见 A3-1 | 确定缺陷 |

### A3 前缀遮蔽 / 歧义

**A3-1 `hook:install` / `hook:uninstall` 缺少 provider 守卫（确定缺陷，跨 provider 副作用）**

```rust
// features/agent/status.rs:1114-1121
"hook:install" | "hook:uninstall" => {
    let enabled = operation.ends_with("install") && !operation.ends_with("uninstall");
    let result = install(enabled);          // ← 固定写 ~/.claude/settings.json
    let current = publish(app, provider, snapshot(app, provider))?;
    ...
}
```

- `install()`（`status.rs:993-1018`）读写 `setting_path()` = `~/.claude/settings.json`，与 provider 无关。
- 由于 `agent::handles`（`agent/mod.rs:59-62`）接受 `codex:`/`claude-code:`/`trae:`/`dsh:` 四个前缀，`codex:hook:install`、`trae:hook:install`、`dsh:hook:install` 都会**安装/卸载 Claude Code hook**，并把结果作为对应 provider 的快照广播出去。
- 对比：`monitor:enable/disable`（`:1061`、`:1072`、`:1087`）与 `hook:set`（`:1102`）都有 `provider == "..."` 守卫，唯独 `hook:install/uninstall` 遗漏。
- 影响：前端目前只调用 `claude-code:hook:install/uninstall`（`api.ts:1854/1858`）与 `codex:hook:set`（`api.ts:1901`），故现网不触发；但这是可被任意已授权窗口利用的越权语义。

**A3-2 `clipboard:url-` 前缀的 `add-domain` 缺少 base 守卫（确定缺陷，类型混淆）**

```rust
// features/runtime/mod.rs:266-288
let (base, operation) = channel.rsplit_once(':').ok_or("Invalid clipboard operation")?;
let (key, fallback) = match base {
    "clipboard:url-blacklist" => ("clipboard-url-blacklist", json!([])),
    "clipboard:url-detect-mode" => ("clipboard-url-detect-mode", json!("http-https")),
    "clipboard:url-monitor" => ("clipboard-url-monitor-enabled", json!(true)),
    _ => return Err("Unknown clipboard preference".into()),
};
if operation == "get" { return Ok(setting(app, key, fallback)); }
let next = if operation == "add-domain" {      // ← 未校验 base
    let mut values = setting(app, key, json!([])).as_array().cloned().unwrap_or_default();
    let domain = normalize_domain(a.as_str().ok_or("Domain missing")?).ok_or("Invalid domain")?;
    ...
    json!(values)
}
```

- `clipboard:url-monitor:add-domain` 会把**数组**写入 `clipboard-url-monitor-enabled`（本应为布尔），`clipboard:url-detect-mode:add-domain` 会把数组写入模式字符串键。
- 后续 `runtime` 轮询读取该键时按布尔/字符串解析，会静默降级（`as_bool()` 返回 `None`）。
- 判定：确定缺陷（可接受通道的越权语义 + 类型混淆）。

**A3-3 同一通道在多模块重复声明（谁先命中）**

| 通道 | 声明位置 | 实际命中 | 说明 |
| --- | --- | --- | --- |
| `updater:version` | `features/updater/mod.rs:75`；`commands/lifecycle.rs:41` | **updater**（`services::handle` 在 `desktop.rs:69`，早于 `lifecycle` 的 `:97`） | `lifecycle.rs:89` 为死分支 |
| `capture-ocr` / `capture-ocr-local` / `capture-translate` | `desktop.rs:41-46`（source 校验）+ `features/capture/tools.rs:338` | capture_tools | 无冲突（`commands/capture.rs` 不含这 3 个） |
| `media:get-volume` / `set-volume` / `get-muted` / `toggle-muted` | `features/system/hardware.rs:182-185` | hardware（`system::handles` 先调 `hardware::handles`，`system/mod.rs:39`） | `features/media/mod.rs` 不含这 4 个，无冲突 |
| `island:scale:*` / `island:shape-mode:*` | `commands/window_settings.rs:45-48` | window_settings | `settings::definition()` 不含这两个 base，无遮蔽 |
| `window:island-display:*` / `window:island-position:*` | `commands/window_settings.rs:41-44` | window_settings | `window::handles` 的 `state_size("island-display:get")` 返回 `None`，无遮蔽 |
| `hotkey:get` / `hotkey:set` vs `hide-hotkey:get` / `hide-hotkey:set` | `shortcuts.rs:70-76` | 同一分支（base 别名） | 语义别名，见 A2-16/17 |

**A3-4 前缀遮蔽顺序风险（未发现实际遮蔽）**

- `agent::handles` 最先执行（`desktop.rs:53`），其 6 个前缀会遮蔽后续所有模块；但 `agent::handle` 对未知通道返回 `Err`（`agent/mod.rs:242`、`status.rs:1261`），**不会静默吞掉**。
- `window::handles` 的 `strip_prefix("window:")` + `state_size` 是**精确模式白名单**（`geometry.rs:51-58` 仅 7 个模式），`window:collapseX`、`window:expand/../x` 等都不会误匹配。
- `download:`/`qishui:`/`music-provider-auth:`/`clipboard:url-` 前缀的未知后缀均返回 `Err`，无静默误匹配。

### A4 大小写 / 编码变体 / 路径穿越

**A4-1 通道匹配的大小写与规范化**

| 项 | 结论 | 证据 |
| --- | --- | --- |
| 大小写敏感 | **是**（全部 `==` / `matches!` / `starts_with` / `strip_prefix` / `strip_suffix` / `rsplit_once`，无 `eq_ignore_ascii_case`） | `desktop.rs:41-100`、`window.rs:32-62`、`storage.rs:31-36` 等 |
| `trim()` / Unicode 规范化 | **无** | 全仓未见对 `channel` 的 `trim` / `to_lowercase` / NFC 归一 |
| 风险 | 低：前端全部使用字面量；动态通道仅 3 类且取值固定（见 1.1）。若未来把用户输入拼入 channel，将得到 `Unknown native desktop operation: {channel}`（`desktop.rs:100`，**回显完整 channel**），不会静默失败 | — |
| 前缀后接 `:` 之外字符 | 仅 `window:`（`state_size` 白名单）、`clipboard:url-`（base+op 白名单）、`download:`/`qishui:`/`music-provider-auth:`/`ollama:`/`customDirect:`/`codex:`/`claude-code:`/`trae:`/`dsh:`（未知后缀 `Err`）——**均无 `window:collapseX` 式误匹配** | `window.rs:33-35`、`runtime/mod.rs:229-273`、`downloads/mod.rs:218`、`business.rs:838`、`auth.rs:256`、`agent/mod.rs:242` |

**A4-2 路径参数（args）中的穿越风险**

| 通道 | 校验 | 证据 | 判定 |
| --- | --- | --- | --- |
| `store:read` / `store:write` / `store:compare-and-swap` 的 key | **严格**：非空、≤180 字符、仅 `[A-Za-z0-9._-]`、禁止 `..` | `infrastructure/storage/store.rs:45-56`（测试 `:164-167` 覆盖 `../escape`、`a..b`、`x/y`、`x\y`、`name:name`、181 字符） | 安全 |
| `wallpaper:read-file-buffer` | **严格**：`canonicalize()` + `starts_with(data_dir/wallpapers)` + 64MB 上限 | `features/files/mod.rs:481-495` | 安全 |
| `app:read-text-file` | **仅大小限制（16MB）**，路径任意 | `files/mod.rs:416-422` | 疑似缺陷（任意文件读取，需已授权窗口） |
| `app:open-file` / `app:open-in-explorer` | **无校验**，直接交给 opener | `files/mod.rs:423-434` | 疑似缺陷（任意路径打开/定位） |
| `app:get-file-icon` / `app:resolve-shortcut` / `app:compute-file-hash` / `font:read-file` / `album:load-thumbnail` / `album:media-info` | **无路径白名单**（仅扩展名/大小限制） | `files/mod.rs:440-441`、`:465-480`、`:518-519` | 疑似缺陷 |
| `wallpaper:load-file` | 仅扩展名白名单 + 128MB 上限，路径任意 | `files/mod.rs:442-464` | 疑似缺陷 |
| `app:search-local-files` | 任意 `root` + `walkdir`（`max_depth ≤ 12`、`limit ≤ 500`、`follow_links(false)`） | `files/mod.rs:557-640` | 疑似缺陷（目录枚举） |
| `app:save-image-as` | 源路径 `fs::copy(text(&a)?, file.path())` 任意；目标由 rfd 对话框确认 | `files/mod.rs:156-211` | 建议改进 |
| `download:start` 的 `savePath` | **无 canonicalize / 无白名单**，直接 `PathBuf::from(path)`，仅检查 `path.exists()` | `features/downloads/mod.rs:306-318` | **确定缺陷（任意路径写入）** |
| `download:pick-save-path` 的文件名 | `safe_name()` 过滤 `<>:"/\|?*` 与控制字符、去除首尾 `.`/空格 | `downloads/mod.rs:221-238` | 安全 |
| `agent:local-tool:execute` 的路径 | `checked_path()`：`normalized()`（消解 `..`）+ workspace 边界（Windows 下大小写折叠 + `root + "\\"` 前缀） | `features/agent/tools.rs:39-102` | 安全（但 `cmd.exec`/`cmd.powershell` 仍可执行任意命令，见 §5） |
| `extension:install` 的 id | `registry(id)` / `removable(id)` 白名单（测试断言 `../escape` 被拒） | `features/extensions/mod.rs:322-328`、`:353-356` | 安全 |

---

## 3. 窗口白名单绕过分析

### 3.1 校验依据

| 层级 | 依据 | 位置 | 说明 |
| --- | --- | --- | --- |
| L1 全局 | `windowing::LABELS.contains(&window.label())` | `commands/desktop.rs:38-40`；`features/windowing/mod.rs:51-60` | `WebviewWindow` 由 Tauri 运行时注入，label 来自 Rust 侧窗口注册表 |
| L2 单通道 | `source(&window, expected)` | `commands/input.rs:41-47` | `window.label() == expected`，否则 `Err("Command restricted to {expected}")` |
| 能力文件 | `capabilities/windows.json` | `src-tauri/capabilities/windows.json:5-6` | 8 个窗口，仅授予 `core:event:default`；**未声明 app 命令权限**（`build.rs:21-23` 无 `app_manifest`），故 `desktop_ipc` / `capture_pixels` 对所有窗口默认可调用 |
| CSP | `"csp": null` + `"withGlobalTauri": true` | `src-tauri/tauri.conf.json:13`、`:15-17` | **无 CSP**，`window.__TAURI__` 全局暴露 |

`LABELS` = `["main", "splash", "guide", "standalone", "tray-menu", "capture", "agent-voice-input", "cli-glow"]`。

### 3.2 未授权窗口调用的结果

- L1 失败：返回 `Err("Unknown command sender".into())`（`desktop.rs:39`）→ Tauri 将 `String` 错误回传前端，Promise **reject**。**不会 panic，也不会静默忽略**。
- L2 失败：返回 `Err("Command restricted to {expected}")`（`input.rs:45`）→ 同上。
- 兜底：未知通道返回 `Err(format!("Unknown native desktop operation: {channel}"))`（`desktop.rs:100`），**回显完整 channel**。

### 3.3 label 是否可被前端伪造

**不可伪造。** 依据：

1. `WebviewWindow::label()` 由 Tauri 运行时在创建窗口时确定，前端 JS 无法设置自身 label。
2. 唯一可由通道参数创建窗口的入口是 `debug:open-window`（`commands/debug.rs:130-138`），但：
   - 仅 `#[cfg(debug_assertions)]` 可达（`desktop.rs:78-81`），release 构建不可调用；
   - 且 `windows::create()` 对 label 做固定白名单校验，任意 label 返回 `Err("Unknown window label")`（`features/windowing/creation.rs:38-49`）。
3. 窗口 URL 由 `creation.rs:38-47` 固定映射到本地页面；`on_navigation` 仅允许 `tauri`/`http`/`https` 且 host ∈ {`tauri.localhost`、`localhost`、`127.0.0.1`}（`creation.rs:100-106`）。

**残留风险（疑似缺陷）**：`csp: null` + `withGlobalTauri: true` + `on_navigation` 允许 `http://127.0.0.1:*`。若本机任意 HTTP 服务可被诱导提供攻击者内容，且 Tauri 未按 origin 隔离 IPC，则该页面可获得完整 `desktop_ipc` 能力（LABELS 只校验 label，不校验 origin）。

### 3.4 没有做 L2 窗口校验的通道（高危面）

**有 L2（`source()`）校验的通道**（共 20 个）：

| 通道 | 限定窗口 | 位置 |
| --- | --- | --- |
| `capture-ocr` / `capture-ocr-local` / `capture-translate` | `capture` | `desktop.rs:41-46` |
| `updater:startup-auto-check-ready` / `-received` | `main` | `desktop.rs:47-52` |
| `window:<7 个 state_size 模式>` | `main` | `window.rs:72-78` |
| `window:transition:begin` / `:complete` | `main` | `window.rs:101`、`:115` |
| `window:enable-mouse-passthrough` / `:disable-mouse-passthrough` | `main` | `window.rs:127` |
| `window:move-delta` / `:start-pill-drag` | `main` | `window.rs:155` |
| `window:maximize` | `standalone` | `window.rs:171` |
| `tray-menu:mounted` / `:ready` / `:close` / `:action` | `tray-menu` | `tray.rs:47/52/60/64` |
| `capture-frame-rendered` / `capture-cancel` / `capture-complete` / `capture-save` | `capture` | `capture.rs:65/69/73` |
| `splash:renderer-ready` / `splash:video-ended` | `splash` | `lifecycle.rs:56/61` |
| `guide:complete` | `guide` | `lifecycle.rs:73` |
| `capture_pixels`（独立命令） | `capture` | `capture.rs:35` |
| `debug:transparency-underlay` / `debug:transparency-sample` / `debug:open-window` | `main` | `debug.rs:60/75/131` |

**无 L2 校验（LABELS 内任意窗口均可调用）的高危通道**：

| 风险类别 | 通道 | 位置 |
| --- | --- | --- |
| 进程退出/重启 | `app:quit`、`app:restart` | `lifecycle.rs:87-88` |
| 全量配置读写（含 `user-account-token` 等敏感键） | `store:read`、`store:write`、`store:compare-and-swap` | `storage.rs:46-78` |
| 本地工具执行（含 `cmd.exec` / `cmd.powershell` 任意命令） | `agent:local-tool:execute` | `agent/mod.rs:140` → `tools.rs:103-180` |
| 任意文件读取/打开/枚举/哈希 | `app:read-text-file`、`app:open-file`、`app:open-in-explorer`、`app:search-local-files`、`app:compute-file-hash`、`app:get-file-icon`、`app:resolve-shortcut`、`font:read-file`、`album:load-thumbnail`、`album:media-info`、`wallpaper:load-file`、`app:save-image-as` | `files/mod.rs:414-523` |
| 任意路径写入 | `download:start`（`savePath`） | `downloads/mod.rs:306-318` |
| SSRF（任意 http/https + 任意 header/body + 响应回传） | `net:fetch` | `music/mod.rs:134` → `music/network.rs:27-86` |
| 剪贴板读写 | `clipboard:read-text`、`clipboard:write-text` | `runtime/mod.rs:234`、`lifecycle.rs:81` |
| 外部 URL 打开 | `clipboard:open-url`（限 http/https） | `lifecycle.rs:94-103` |
| 更新安装 | `updater:check`、`updater:download`、`updater:install` | `updater/mod.rs:180/227/256` |
| 系统进程/性能信息 | `system:open-task-manager`、`system:running-processes:*`、`system:open-windows:with-icons:get`、`system:focused-window:get`、`system:performance-snapshot:get` | `system/mod.rs:82-195` |
| 日志写入（无长度限制） | `log:write` | `files/mod.rs:505-517` |
| 设置事件伪造（允许任意 `store:*` 广播） | `settings:preview` | `window_settings.rs:98-113` |
| 开机自启注册 | `island:autostart:set` | `autostart.rs:95-124` |
| 窗口控制 | `window:hide`、`window:show`、`window:close`、`window:minimize`、`window:start-dragging`、`window:get-bounds`、`window:get-mouse-position`、`window:get-mouse-window-state`、`window:island-displays:list` | `window.rs:145-189` |
| 独立窗口开关 | `app:open-standalone-window`、`app:close-standalone-window` | `window.rs:190-199` |
| 首次启动标记重置 | `guide:reset` | `lifecycle.rs:77-80` |
| 外部程序调用（ffmpeg/ffprobe） | `image-compression:start`、`format-factory:extract-track`、`wallpaper:video:prepare/cover/probe` | `images/mod.rs:97`、`files/mod.rs:212`、`wallpaper/video.rs:202-320` |
| 音乐/账号会话操作 | `qishui:*`、`music-provider-auth:*`（含清除 cookie） | `music/business.rs`、`music/auth.rs:231-251` |
| CLI 状态/权限裁决 | `claude-code:permission:resolve`、`*:events:clear`、`*:sessions:delete`、`*:hook:*`、`*:monitor:*` | `status.rs:1056-1262` |

> 说明：`capture.js` 就在 `capture` 窗口中读取 `user-account-token`（`capture.js:1149`）并传给 `capture-ocr`（`capture.js:1153`），说明"任意窗口可读全部 store"是当前设计前提，而非偶发。

---

## 4. args 反序列化健壮性

### 4.1 接收方式

- `desktop_ipc(app, window, channel: String, args: Vec<Value>)`（`desktop.rs:32-37`）：**弱类型** `serde_json::Value` 数组。
- 各模块统一用 `args.first().unwrap_or(&Value::Null)` / `args.get(1)` + `as_str()` / `as_u64()` / `as_f64()` / `as_bool()` / `as_array()` 手动取值。
- **全仓未使用 `#[derive(Deserialize)]` 强类型入参**；`serde_json::from_value` 仅出现 1 次且带默认值：

```rust
// src-tauri/src/state/mod.rs:43-45
serde_json::from_value(store.value("island-position-offset", json!({"x":0,"y":0})))
    .unwrap_or_default();
```

### 4.2 panic 风险

| # | 位置 | 模式 | 判定 |
| --- | --- | --- | --- |
| 1 | 全仓（`store.lock().unwrap()`、`state.inner.lock().unwrap()`、`CHATS.lock().unwrap()`、`PERMISSIONS.lock().unwrap()`、`codex_hooks::LOG_VIEW.lock().unwrap()` 等） | `Mutex::lock().unwrap()` | **疑似缺陷**：任一持锁线程 panic 会毒化 Mutex，后续所有 IPC 调用 panic（`PoisonError`），属架构级可用性风险 |
| 2 | `commands/window.rs:75` | `a.as_u64().unwrap_or(0).min(30000)` | 安全（默认值 + 上限） |
| 3 | `commands/window.rs:102-105` | `.filter(\|id\| *id > 0).ok_or("Invalid transition id")?` | 安全 |
| 4 | `commands/window.rs:119` | `s.transition != a.as_u64()`（非数字 → `None` ≠ `Some(id)` → 提前返回） | 安全 |
| 5 | `features/system/hardware.rs:216-230` | `as_f64().filter(is_finite)` + `round().clamp(0.,100.) as u8` | 安全 |
| 6 | `features/files/mod.rs:562-567` | `as_u64().unwrap_or(120).clamp(1,500) as usize`；`as_u64().unwrap_or(8).min(12) as usize` | 安全 |
| 7 | `features/images/mod.rs:102-107` | `as_f64().filter(is_finite).unwrap_or(80.).floor().clamp(10.,100.) as u64` | 安全 |
| 8 | `features/downloads/mod.rs:319-327` | `as_u64().unwrap_or(8).clamp(1,16)` | 安全 |
| 9 | `features/agent/tools.rs:36-38` | `value[key].as_u64().unwrap_or(fallback).clamp(min, max)` | 安全 |
| 10 | `features/agent/mod.rs:183-192` | chat session id：非空 + `len() <= 200`；`chats.len() >= 64` 上限 | 安全 |
| 11 | `features/agent/mod.rs:267-278` | `EXECUTIONS` 500 上限 + 过期清理 | 安全 |
| 12 | `features/capture/tools.rs:48-60`、`:236-260` | dataURL MIME/尺寸/base64 校验 + 10MB 上限 | 安全 |
| 13 | `features/mail/mod.rs:502-504` | `uid` 必须全为 ASCII 数字 | 安全 |

**结论：未发现 `serde_json::from_value(...).unwrap()` / `.expect()` 形式的畸形 args panic 路径。**

### 4.3 整数溢出 / 截断风险

| # | 位置 | 代码 | 风险 | 判定 |
| --- | --- | --- | --- | --- |
| 1 | `features/agent/status.rs:1295-1302` | `let start = offset.min(total); let base = event["detailSource"]["offset"].as_u64().unwrap_or(0); file.seek(SeekFrom::Start(base + start))` | `base + start` 为 **u64 加法**，debug 构建溢出 panic、release 回绕；`base` 来自本地 transcript 元数据（可被污染） | 疑似缺陷 |
| 2 | `features/runtime/mod.rs:209` + `:157-160` | `.ok_or("Invalid wakeup deadline")? as i64` 后 `(deadline - now).clamp(1, 60000) as u64` | 超大 u64 → `as i64` 截断为负 → clamp 到 1 → 立即唤醒（语义错误，非 panic） | 疑似缺陷 |
| 3 | `features/music/mod.rs:155` | `value.as_f64().unwrap_or(0.) as u64`（已 `clamp(1000., 1800000.)`） | 安全 | — |
| 4 | `features/agent/status.rs:1304` | `file.take((total - start).min(65540))`（`start ≤ total` 已保证） | 无下溢 | — |
| 5 | `features/downloads/mod.rs:493-497` | `first + done + chunk.len() as u64 > end + 1` | 均为实际字节计数，无外部输入 | — |

### 4.4 错误回传路径（内部细节泄露）

- 全局错误类型 `pub(crate) type Result<T> = std::result::Result<T, String>`（`shared/error.rs:23`）→ **所有 `Err(String)` 原文回传前端**。
- 典型泄露点：
  - `desktop.rs:100`：`Unknown native desktop operation: {channel}`（回显 channel）
  - `infrastructure/storage/store.rs:84`：`serde_json::from_slice(...).map_err(\|e\| e.to_string())`（回显 serde 解析细节）
  - `files/mod.rs:418/454/478` 等：`e.to_string()`（回显**完整本地路径**与 IO 错误）
  - `agent/tools.rs:96-99`：`Path outside Agent workspaces: {target}`（回显规范化后的绝对路径）
- 判定：**建议改进**（错误分类 + 路径脱敏）。

### 4.5 其它 args 健壮性问题

| # | 问题 | 位置 | 判定 |
| --- | --- | --- | --- |
| 1 | `args: Vec<Value>` **无长度/体积上限**，前端可传超大数组/字符串（DoS 面） | `desktop.rs:36` | 建议改进 |
| 2 | `log:write` 无长度限制、无速率限制，可无限追加 `renderer.log`（磁盘增长 + 日志注入） | `files/mod.rs:505-517` | 疑似缺陷 |
| 3 | `store:write` 的 value 无大小上限（缓存有 512KB/8MB 预算，但落盘无限制） | `storage.rs:48-62`、`store.rs:107-132` | 建议改进 |
| 4 | `net:fetch` 无 host 白名单（可访问 `127.0.0.1`/内网），响应体回传前端 | `music/network.rs:27-86` | 疑似缺陷（SSRF） |
| 5 | `settings:preview` 允许任意 `store:*` 通道广播给所有窗口（事件伪造） | `window_settings.rs:98-113` | 建议改进 |
| 6 | `image-compression:start` 的 `inputPaths` 限 1-200，但 `outputDir` 任意 | `images/mod.rs:97-118` | 建议改进 |

---

## 5. prototype 污染 / 键名注入

| # | 位置 | 问题 | 判定 |
| --- | --- | --- | --- |
| 1 | `infrastructure/storage/store.rs:45-56` | `store:read/write/compare-and-swap` 的 key 校验严格（非空、≤180、`[A-Za-z0-9._-]`、禁 `..`），**无路径穿越、无键名注入**；key 还会拼入广播事件名 `store:{key}`（`storage.rs:63`），因字符集受限无注入风险 | 安全 |
| 2 | `features/agent/status.rs:1134-1141`、`:1154-1160` | `state["deletedBeforeBySession"][id] = json!(now())`：**用户可控的 session id 直接作为 JSON 对象键**，无长度/字符集校验（Rust `serde_json::Map` 无 prototype 污染，但可写入任意键名并持久化到 `trae-status-state` / `dsh-status-state`） | 建议改进 |
| 3 | `features/agent/status.rs:1205-1213` | `permissions.retain(\|id, sender\| ...)` 中 `id` 来自 `PERMISSIONS` 内部键，非外部输入 | 安全 |
| 4 | `commands/storage.rs:63` | `windows::broadcast(&app, &format!("store:{key}"), value.clone())` — key 已校验 | 安全 |
| 5 | `features/agent/mod.rs:198` | `format!("{prefix}:chat:event:{id}")` 作为 Rust→前端事件通道名，id 长度 ≤200 且非空 | 安全 |
| 6 | `commands/window_settings.rs:98-113` | `settings:preview` 的 channel 参数：允许 `store:` 前缀的**任意**后缀（无白名单），可向所有窗口广播任意 `store:*` 事件 | 建议改进 |
| 7 | `features/downloads/mod.rs:306-313` | `download:start` 的 `savePath` 直接作为写入路径（键名/路径注入的等价物） | **确定缺陷** |
| 8 | `features/downloads/mod.rs:138-142`、`:221-238` | `download:pick-save-path` 的文件名经 `safe_name()` 过滤 | 安全 |
| 9 | `features/files/mod.rs:557-584` | `app:search-local-files` 的 `excludeDirs` / `extensions` 数组无长度限制 | 建议改进 |
| 10 | `features/extensions/mod.rs:259-291` | `extension:*` 的 id 经 `registry()`/`removable()` 白名单 | 安全（但整个子系统为死代码，见 A2） |
| 11 | 前端侧 | 未发现把用户输入直接作为对象 key 传给 Rust 的调用（`storeWrite` 的 key 均为常量 `*_STORE_KEY`；`capture.js` 传固定字符串） | 安全 |

> 说明：Rust 侧使用 `serde_json::Value`/`Map<String, Value>`，**不存在 JS 原型链污染**；本节风险集中于"键名/路径未校验"而非 prototype pollution。

---

## 6. 问题清单（按严重程度排序）

| # | 严重度 | 问题 | 证据 | 判定 |
| --- | --- | --- | --- | --- |
| 1 | 高 | `download:start` 的 `savePath` 未做任何路径校验，可写入任意位置（仅要求目标不存在） | `features/downloads/mod.rs:306-318` | **确定缺陷** |
| 2 | 高 | `agent:local-tool:execute` 可执行任意命令（`cmd.exec` / `cmd.powershell`），workspace 仅约束 `cwd`，且**无 L2 窗口校验** | `features/agent/tools.rs:103-180`、`agent/mod.rs:140`、`desktop.rs:53-55` | 疑似缺陷（设计如此，但缺窗口收敛） |
| 3 | 高 | `net:fetch` 无 host 白名单，可对 `127.0.0.1`/内网发起任意 method/header/body 请求并回传响应（SSRF） | `features/music/network.rs:27-86`、`music/mod.rs:134` | 疑似缺陷 |
| 4 | 高 | `status.rs` 的 `hook:install` / `hook:uninstall` 缺少 provider 守卫：`codex:`/`trae:`/`dsh:` 前缀均可安装/卸载 **Claude Code** hook（写 `~/.claude/settings.json`） | `features/agent/status.rs:1114-1121`、`:993-1018`、`agent/mod.rs:59-62` | **确定缺陷** |
| 5 | 高 | `app:read-text-file` / `app:open-file` / `app:open-in-explorer` / `app:search-local-files` / `app:compute-file-hash` / `album:*` / `font:read-file` / `wallpaper:load-file` / `app:get-file-icon` / `app:resolve-shortcut` 无路径白名单（仅大小/扩展名限制），任意已授权窗口可读取/打开任意文件 | `features/files/mod.rs:414-523` | 疑似缺陷 |
| 6 | 中 | `runtime.rs` 的 `add-domain` 分支缺少 base 守卫：`clipboard:url-monitor:add-domain` / `clipboard:url-detect-mode:add-domain` 会把数组写入布尔/字符串设置项（类型混淆） | `features/runtime/mod.rs:266-288` | **确定缺陷** |
| 7 | 中 | `updater:check/download/install` 因 `tauri.conf.json` 的 `plugins.updater.pubkey` 为空而必然失败（`NATIVE_UPDATE_SIGNING_KEY_NOT_CONFIGURED`），前端三个调用为功能性死通道 | `tauri.conf.json:43`、`features/updater/mod.rs:117-126`、`:231`、`:258-263` | **确定缺陷（配置）** |
| 8 | 中 | `app:quit` / `app:restart` / `store:*` / `guide:reset` / `window:hide` / `window:close` / `window:minimize` / `app:open-standalone-window` / `app:close-standalone-window` / `clipboard:read-text` / `clipboard:write-text` / `log:write` / `island:autostart:set` 等高危通道**无 L2 窗口校验**，LABELS 内任意窗口（含 `capture`、`tray-menu`、`cli-glow`、`agent-voice-input`、`splash`）均可调用 | `commands/lifecycle.rs:77-88`、`commands/storage.rs:46-78`、`commands/window.rs:145-199`、`features/files/mod.rs:505-517` | 疑似缺陷 |
| 9 | 中 | `csp: null` + `withGlobalTauri: true` + `on_navigation` 允许 `http://127.0.0.1:*`；LABELS 只校验 label 不校验 origin，任一窗口内的 XSS 即可获得完整 `desktop_ipc` 能力 | `tauri.conf.json:13`、`:15-17`、`features/windowing/creation.rs:100-106`、`capabilities/windows.json:5-6` | 疑似缺陷 |
| 10 | 中 | `extension:list/install/uninstall` 整个子系统前端零调用（死代码），但仍暴露下载 + 解压 + 目录删除能力 | `features/extensions/mod.rs:252-296` | **确定缺陷（死代码）** |
| 11 | 中 | `status.rs` 的 `base + start`（u64 加法）存在溢出风险：debug 构建 panic、release 回绕 | `features/agent/status.rs:1295-1302` | 疑似缺陷 |
| 12 | 中 | `runtime.rs` 的 `deadline as i64` 截断：超大 u64 → 负数 → clamp 到 1 → 立即唤醒 | `features/runtime/mod.rs:209`、`:157-160` | 疑似缺陷 |
| 13 | 中 | `log:write` 无长度/速率限制，可无限追加日志（磁盘增长 + 日志注入） | `features/files/mod.rs:505-517` | 疑似缺陷 |
| 14 | 中 | 全仓 `Mutex::lock().unwrap()`：任一持锁线程 panic 将毒化 Mutex，导致后续所有 IPC 调用 panic | `commands/storage.rs:47`、`commands/window.rs:84/107/118/146`、`features/agent/mod.rs:201`、`features/agent/status.rs:1063` 等 | 疑似缺陷 |
| 15 | 中 | `settings:preview` 允许任意 `store:*` 通道向所有窗口广播（事件伪造） | `commands/window_settings.rs:98-113` | 建议改进 |
| 16 | 低 | `args: Vec<Value>` 无长度/体积上限；`store:write` 的 value 无落盘大小上限 | `commands/desktop.rs:36`、`infrastructure/storage/store.rs:107-132` | 建议改进 |
| 17 | 低 | 错误回传未脱敏：`Err(String)` 原文回传前端，含完整本地路径、serde 解析细节与 channel 回显 | `shared/error.rs:23`、`desktop.rs:100`、`store.rs:84`、`files/mod.rs:418`、`agent/tools.rs:96-99` | 建议改进 |
| 18 | 低 | `status.rs` 的 `state["deletedBeforeBySession"][id]` 使用用户可控 id 作为 JSON 键（无长度/字符集校验） | `features/agent/status.rs:1134-1141`、`:1154-1160` | 建议改进 |
| 19 | 低 | 死分支/别名：`updater:version` 在 `lifecycle.rs:89` 永不可达；`window:show`（`window.rs:49/167`）、`download:get`（`downloads/mod.rs:154`）、`wallpaper:video:probe/prepare/clear-cache`（`files/mod.rs:63/64/66`）、`agent-voice-input:show/hide`（`window.rs:59-60`）、`hide-hotkey:get/set`（`shortcuts.rs:70-76`）前端无调用 | 见 §A2 | 建议改进 |
| 20 | 低 | `debug:*` 5 个通道仅 debug 构建可达，其中 `debug:open-window` 可创建窗口（label 有白名单，release 不可达） | `commands/debug.rs:31-40`、`:130-138`、`desktop.rs:78-81` | 建议改进 |

---

## 7. 审计方法与局限

**方法**

1. 前端：PowerShell + 正则批量提取 `desktop.invoke` / `desktop.send` / `invokeBytes` / `tauri.core.invoke` 首参、`channel:` 对象字面量、`subscribeCliStatus` 第二参数；覆盖 `src/**` 下 `*.ts/*.tsx/*.js`（排除 `node_modules`），共 344 处命中、279 个唯一 IPC 通道。
2. Rust：提取 `src-tauri/src/**/*.rs` 中所有形如 `a:b` 或 `a-b` 的字符串字面量（1009 处、492 个唯一值），再逐模块阅读 `handles()` / `handle()` / `match channel` / `starts_with` / `strip_prefix` / `strip_suffix` / `rsplit_once` 判定逻辑，整理出精确与前缀两类清单。
3. 逐条比对双侧清单，输出 A1/A2/A3/A4 四类 diff。
4. 逐模块核对窗口校验（`source()`）覆盖范围、args 取值方式与路径/键名校验。

**局限**

- 纯静态分析，未运行应用验证运行时行为；`release` 与 `debug` 构建差异仅依据 `#[cfg(debug_assertions)]` 标注判断。
- 未审计 Tauri 框架层对 IPC 的 origin 隔离实现（仅依据 `csp: null` 与 `capabilities/windows.json` 推断）。
- 未覆盖 `src-tauri/src/features/agent/system_tools.rs` 等单行压缩代码中的全部参数校验细节（仅抽样）。
- 事件通道（Rust → 前端 `eisland-ipc`）仅在必要时引用，未做完整双侧比对。
