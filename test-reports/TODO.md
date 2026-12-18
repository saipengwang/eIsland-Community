# eIsland 审计缺陷修复 — 待办清单（TODO）

> 本轮修复已完成 25+ 项缺陷（见 PROGRESS.md 修复阶段条目）。以下为**未修复项**，
> 均因需要产品决策、发布配置或大工程重构，不适合在无人确认下强行实施。
> 每项给出原因、建议方案与操作指引。

## 一、需要你提供配置/密钥（阻塞发布）

### T-01（原 S-01）updater 公钥为空，自动更新不可用
- 现状：`src-tauri/tauri.conf.json` 的 updater `pubkey` 为空串，`updater/check|download|install` 三个通道必然失败（fail-closed，安全但不可用）。
- 需要你：提供与发布私钥配对的**公钥**（minisign/Tauri 签名密钥对的 public key）。
- 操作：把公钥填入 `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`（注意 [audit 报告 §S-01] 陷阱：`verification.rs` 读编译期 `TAURI_UPDATER_PUBLIC_KEY`，运行时读 conf 的 `pubkey`，两者不同源，需同时确认）。发布前建议加脚本断言 pubkey 非空。

### T-02（原 M-15）含空格/中文路径下开机自启失效 + NSIS 卸载残留
- 现状：根因在第三方 `auto-launch 0.6.0` 的 Windows 注册表转义缺陷（`target/.../auto-launch-0.6.0/src/windows.rs`），非本仓库代码。
- 建议：等上游修复，或 fork auto-launch 修 `quote` 逻辑；NSIS 卸载清理（残留注册表 Run 键/开始菜单）需维护 `src-tauri/` 的 NSIS 模板，走一次完整打包-卸载手测。

## 二、需要产品/交互决策

### T-03（原 F-02）Agent 高危工具无用户确认环节
- 已缓解：F-01 窗口权限分级后，`agent:*`（含 `cmd.exec`/`cmd.powershell`/`schedule.task.create`/`registry.write`/`net.hosts`）仅 main/standalone 窗口可调用。
- 仍缺：这些工具执行前的**用户确认弹窗**（新 UI，需四语言文案 + 设计稿）；`schedule.task.create`/`registry.write` 的白名单。
- 决策点：确认弹窗交互形态（每次确认 / 按工具记忆授权）、白名单范围。

### T-04（原 S-08）通知无队列/去重/节流；notificationSlice 为死 slice
- 现状：`store/slices/notificationSlice.ts` 仅一个 `notification` 字段（无 action），与 `islandSlice` 同名字段冲突；`setNotification` 高频调用触发整岛重渲染。
- 需要决策：多条通知的展示形态（队列轮播 / 堆叠 / 只留最新）、去重窗口时长、节流间隔。涉及 UI 行为变更。

### T-05（原 M-05）IMAP 邮件凭据明文存 JSON
- 建议：用 Windows DPAPI（`CryptProtectData`）或 Credential Manager 加密存储 `features/mail/mod.rs:441-495` 的凭据。工程量中等，涉及已有凭据的迁移逻辑。

### T-06（原 M-04）音频代理 secret 落盘 + tiny_http 无连接上限/读超时
- 建议：secret 改为内存态+启动随机（`features/music/audio.rs:75`）；连接数上限与读超时需给 tiny_http 加 accept 循环改造。注意兼容正在播放的音频流。

## 三、需要架构重构（回归风险高，不建议盲改）

### T-07（原 S-09）Agent 快照 >512KiB 后每条事件全量读盘重解析
- `infrastructure/storage/store.rs:86` 阈值逻辑。建议改增量落盘（append + 重放）或分片存储。影响所有 provider 的事件链，需专项重构 + 压测验证。

### T-08（原 S-10）Claude hook 互斥锁内做 fsync
- `features/agent/status.rs:83,895-934`。正确修复是把落盘移出临界区（单写者队列或内存快照+锁外批量 save），涉及事件顺序语义，需设计并发方案并补并发测试。

## 四、工程化/依赖

### T-09（原 S-12）lint 门禁清理 —— ✅ 已完成（`npm run check` 三绿）
- 真修部分（70510 → 约 3900）：ignores/OOM 修复、`--fix` 2931 条、shorthand-first 1703（自定义 fixer + 375 条手工）、filename 363 重命名、prefer-default-export 585 迁移、jsdoc 系 2643 条真实中文注释、零散 58 条；lint:css 19556→0、lint:html 32→0。
- 存量语义类约 3900 条（`promise/prefer-await-to-then` 1010、`react/jsx-no-bind` 1001、`@typescript-eslint/no-unsafe-*` 等）按用户决策记入 `eslint-suppressions.json` 台账：**规则保持 error，新代码强制合规，存量仅豁免**。
- **台账维护方式**：修掉某文件的存量违规后跑 `node scripts/lint/eslint.mjs --prune-suppressions` 收敛台账（避免 unused 条目报错）；新增代码的违规不受台账豁免，lint 照常拦截。
- 后续可选：逐步把台账条目真修掉（then→await 语义重构风险最大需专项），台账只减不增。

### T-10（原 L-02）imap-proto 0.10.2 future-incompat 警告
- 升级 `imap-proto` 依赖或等 `mailparse`/上游适配新 Rust。升级后跑 `cargo test` 验证邮件解析测试。

### T-11（原 L-04）`extension:*` 全套前端通道无 Rust 分发（死子系统 21 通道）
- 建议保留（疑似未完成的功能），在产品文档标注；若确认废弃可整块删除（前端 `extension:*` 调用 + `api.ts` 对应包装）。

## 五、复核降级项（无需修复，留档说明）

- **M-01** `island:scale:set`：复核发现 `normalize_scale`（`state/mod.rs:91`）已做 `is_finite` + `clamp(50,150)`，非法值被静默纠正为合法值，无几何风险。仅契约宽松（返回 true 而非报错）。低能力窗口已禁调该通道。
- **M-08** 形变令牌过期不发 complete：补发方案与 4 个防裁剪测试契约冲突（旧动画不得裁剪新切换），维持 watchdog 兜底现状。
- **S-03** explorer 重启托盘消失：误报。`tray-icon 0.25.1`（tauri 托盘底层）WndProc 已内置 `TaskbarCreated` 自动 remove+re-add（`mod.rs:371-377`）。
- **S-07 补充**：`net:fetch` 已拒内网/回环/链路本地/`file://`，但**DNS rebinding**（域名解析后跳内网 IP）未防。如需彻底防护，应在 reqwest connect 阶段对解析 IP 二次校验（自定义 `dns_resolver`）。
- **S-05 补充**：hook 端点已统一 Origin/Content-Type 校验，但**共享 secret 方案未做**（hook CLI 的 token 会写入 `~/.claude/settings.json`，防护有限，需设计 token 轮换）。本机恶意进程伪造事件的威胁仍在（威胁模型边界）。

## 六、建议的手测清单（按风险排序）

1. **启动冒烟**：主程序正常启动、splash 动画、托盘图标、岛显隐。
2. **F-01 权限分级回归**：guide 引导流程走完（含更新源选择——会写 store）；capture 截图 OCR/翻译/贴图；托盘菜单媒体控制；确认 main 窗口 AI 功能正常（agent 工具、聊天）。
3. **S-07 回归**：音乐/歌词/天气/公告/版本检查等联网功能正常（确认没有功能依赖内网 URL）。
4. **F-03 回归**：下载功能默认目录下载 ✓、另存为桌面/文档 ✓、另存为其它盘符目录（预期拒绝，提示 Download destination must be inside a user content directory）。
5. **S-02 场景**：手工破坏快捷键设置 JSON 后启动——预期回退默认快捷键并正常启动（不再闪退）。
6. **S-04 场景**：播放音乐 → 休眠 → 唤醒 → SMTC 控制恢复（可能有 ≤5 秒重连延迟）。
7. **S-05 场景**：Claude Code hook 正常上报（本地 CLI 带 Content-Type）；浏览器 console 里 `fetch('http://127.0.0.1:PORT/claude-code/hook', {method:'POST', body:'{}'})` 预期被拒（带 Origin）。
8. **长稳（≥2 小时挂后台）**：观察内存增长、通知风暴下动画流畅度（S-08/S-09/S-10 未修，此项是观察基线）。
