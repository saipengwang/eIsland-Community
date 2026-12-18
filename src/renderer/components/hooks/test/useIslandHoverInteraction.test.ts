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

/**
 * @file useIslandHoverInteraction.test.ts
 * @description 悬停交互 Hook 的真实鼠标工具、状态配置、歌词比对、轮询与资源清理测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lifecycleHooks } from '../../components/test/contentLifecycleHarness';
import { hookMocks } from '../../test/elementHarness';
import { browser, renderWithHooks, resetBrowser, runEffects, settle, unmountHooks } from '../../../test/authHookHarness';
import useIslandStore from '../../../store/isLandStore';
import { useLyricsDisplayStore } from '../../../store/lyricsDisplayStore';
import useIslandHoverInteraction from '../useIslandHoverInteraction';
vi.hoisted(() => { vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { hostname: 'localhost' } })); });
vi.mock('react', async (load) => ({ ...(await load<typeof import('react')>()), ...hookMocks, ...lifecycleHooks }));
vi.mock('react-i18next', async (load) => ({ ...(await load<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }));
type Options = Parameters<typeof useIslandHoverInteraction>[0];
const mouse = vi.fn(() => Promise.resolve({ mousePosition: { x: 20, y: 20 }, bounds: { x: 0, y: 0, width: 100, height: 100 } }));
const query = vi.fn(() => null as object | null);
beforeEach(() => {
  vi.useFakeTimers(); resetBrowser(); query.mockReturnValue(null); mouse.mockImplementation(() => Promise.resolve({ mousePosition: { x: 20, y: 20 }, bounds: { x: 0, y: 0, width: 100, height: 100 } }));
  vi.stubGlobal('document', { querySelector: query });
  vi.stubGlobal('window', Object.assign(browser, { api: { ...browser.api, getMouseWindowState: mouse } }));
  useIslandStore.setState({ uiStateLocked: false, isPlaying: false, isMusicPlaying: false, hoverReturnLyrics: false, syncedLyrics: null, translationLyrics: null, lyricsLoading: false, currentPositionMs: 0,
    islandActivities: [], islandPrimaryOverrideId: null, islandDismissedId: null, detachedIslandActivities: [],
    timerData: { ...useIslandStore.getState().timerData, state: 'idle' } });
  useLyricsDisplayStore.setState({ lyricsEnabled: true });
});
afterEach(() => { unmountHooks(); vi.useRealTimers(); vi.unstubAllGlobals(); });
/**
 * 创建来自调用方的真实参数边界与可观察回调。
 * @param state - 灵动岛状态。
 * @returns 交互 Hook 参数。
 */
function options(state: Options['state'] = 'idle') {
  return { state, setHover: vi.fn(), setExpanded: vi.fn(), setExpandTab: vi.fn(), setIdle: vi.fn(), setLyrics: vi.fn(), setLyricsTranslation: vi.fn(), setCli: vi.fn(), setVideo: vi.fn(),
    isHoveringRef: { current: false }, idleClickExpandRef: { current: false }, expandLeaveIdleRef: { current: false }, maxExpandLeaveIdleRef: { current: false },
    enterTimerRef: { current: null as ReturnType<typeof setTimeout> | null }, leaveTimerRef: { current: null as ReturnType<typeof setTimeout> | null } };
}
/** 音乐活动注册表夹具：回落仲裁以注册表胜者为准 */
const musicActivity = { id: 'music', kind: 'music' as const, relevanceScore: 40, startedAt: 1 };
/** CLI 活动注册表夹具 */
const cliActivity = { id: 'cli:claude', kind: 'cli' as const, provider: 'claude' as const, relevanceScore: 70, startedAt: 1 };
/**
 * 让鼠标定位叶边界返回窗口外的坐标。
 * @returns 无返回值。
 */
function outside(): void {
  mouse.mockResolvedValue({ mousePosition: { x: -1, y: 20 }, bounds: { x: 0, y: 0, width: 100, height: 100 } });
}
/**
 * 执行目标 effect 以及新注册的进入/离开回调。
 * @param input - 当前交互参数。
 * @returns 当前轮异步操作完成结果。
 */
async function mount(input: Options): Promise<void> {
  renderWithHooks(() => useIslandHoverInteraction(input)); runEffects(); await settle(); await vi.advanceTimersByTimeAsync(1);
}
describe('useIslandHoverInteraction 真实轮询和状态交互', () => {
  it('Pill 归位后首次移入 Notch 即展开，即使上一轮鼠标查询尚未返回', () => {
    mouse.mockImplementation(() => new Promise(() => {}));
    const input = options();
    const render = (pill: boolean) => renderWithHooks(() => useIslandHoverInteraction({ ...input, forceClickToHover: pill }));
    const enterPill = render(true);
    runEffects();
    enterPill();
    expect(input.setHover).not.toHaveBeenCalled();
    const enterNotch = render(false);
    runEffects();
    input.isHoveringRef.current = true;
    enterNotch();
    expect(input.setHover).toHaveBeenCalledOnce();
  });
  it('Notch 设置为点击展开时，首次移入仍等待点击', () => {
    const input = options();
    input.idleClickExpandRef.current = true;
    const enter = renderWithHooks(() => useIslandHoverInteraction(input));
    runEffects();
    enter();
    expect(input.setHover).not.toHaveBeenCalled();
  });
  it.each(['idle', 'hover'] as const)('窗口内 %s 自动进入 hover', async (state) => {
    const input = options(state); await mount(input);
    expect(input.setHover).toHaveBeenCalledOnce(); expect(input.isHoveringRef.current).toBe(true);
    expect(input.setExpanded).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50); expect(input.setHover).toHaveBeenCalledOnce();
  });
  it('CLI 上岛悬浮直达完整控制台（maxExpand cli）', async () => {
    const input = options('cli'); await mount(input);
    expect(useIslandStore.getState()).toMatchObject({ state: 'maxExpand', maxExpandTab: 'cli' });
    expect(input.setHover).not.toHaveBeenCalled(); expect(input.isHoveringRef.current).toBe(true);
  });
  it('CLI 悬浮直达控制台后移出强制回落 CLI 态', async () => {
    useIslandStore.setState({ islandActivities: [cliActivity] });
    const input = options('cli');
    await mount(input);
    input.state = 'maxExpand'; await mount(input);
    outside(); await vi.advanceTimersByTimeAsync(50);
    expect(input.setCli).toHaveBeenCalledOnce(); expect(input.setIdle).not.toHaveBeenCalled();
    expect(input.isHoveringRef.current).toBe(false);
  });
  it.each(['lyrics', 'lyricsTranslation'] as const)('音乐上岛 %s 悬浮直接展开到歌曲页', async (state) => {
    const input = options(state); await mount(input);
    expect(input.setExpanded).toHaveBeenCalledOnce(); expect(input.setExpandTab.mock.calls).toEqual([['song']]);
    expect(input.setHover).not.toHaveBeenCalled();
    expect(input.isHoveringRef.current).toBe(true);
    expect(browser.api.disableMousePassthrough).toHaveBeenCalledTimes(1);
  });
  it('音乐上岛悬浮展开后移出，播放中强制回落歌词态且不受 expandLeaveIdle 约束', async () => {
    const input = options('lyrics');
    useIslandStore.setState({ isPlaying: true, isMusicPlaying: true, islandActivities: [musicActivity], mediaInfo: { title: 'Song', artist: '', album: '', duration_ms: 0 } });
    await mount(input);
    expect(input.setExpanded).toHaveBeenCalledOnce();
    outside(); await vi.advanceTimersByTimeAsync(50);
    expect(input.setLyrics).toHaveBeenCalledOnce(); expect(input.setIdle).not.toHaveBeenCalled();
  });
  it('音乐上岛悬浮展开后移出，暂停且会话仍在时回落歌词态', async () => {
    const input = options('lyrics');
    useIslandStore.setState({ isPlaying: false, isMusicPlaying: true, islandActivities: [musicActivity], mediaInfo: { title: 'Song', artist: '', album: '', duration_ms: 0 } });
    await mount(input);
    outside(); await vi.advanceTimersByTimeAsync(50);
    expect(input.setLyrics).toHaveBeenCalledOnce(); expect(input.setIdle).not.toHaveBeenCalled();
  });
  it.each(['idle', 'lyrics', 'lyricsTranslation'] as const)('点击展开模式 %s 只禁用穿透，退出恢复且重复请求去重', async (state) => {
    const input = options(state); input.idleClickExpandRef.current = true; await mount(input);
    expect(input.setHover).not.toHaveBeenCalled(); expect(browser.api.disableMousePassthrough).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(50); expect(browser.api.disableMousePassthrough).toHaveBeenCalledOnce();
    outside(); await vi.advanceTimersByTimeAsync(50); expect(browser.api.enableMousePassthrough).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(50); expect(browser.api.enableMousePassthrough).toHaveBeenCalledOnce();
  });
  it('forceClickToHover 在 ref 关闭时仍保持点击展开', async () => {
    const input = { ...options(), forceClickToHover: true }; await mount(input);
    expect(input.setHover).not.toHaveBeenCalled(); outside(); await vi.advanceTimersByTimeAsync(50);
    expect(browser.api.enableMousePassthrough).toHaveBeenCalledOnce();
  });
  it.each(['notification', 'agent', 'stt', 'agentVoiceInput', 'guide', 'login', 'register', 'resetPassword', 'payment', 'announcement', 'questionnaire', 'musicProvidersLogin'] as const)('专用面板 %s 在窗口内禁用穿透，窗口外不退出', async (state) => {
    const input = options(state); await mount(input); outside(); await vi.advanceTimersByTimeAsync(50);
    expect(browser.api.disableMousePassthrough).toHaveBeenCalledOnce(); expect(input.setHover).not.toHaveBeenCalled(); expect(input.setIdle).not.toHaveBeenCalled();
  });
  it('CLI 会话活跃时离开 hover 回落 CLI 态，与歌词回落同等地位', async () => {
    const input = options('hover'); input.isHoveringRef.current = true; outside();
    useIslandStore.setState({ islandActivities: [cliActivity] });
    await mount(input);
    expect(input.setCli).toHaveBeenCalledOnce(); expect(input.setIdle).not.toHaveBeenCalled();
  });
  it('CLI 会话不活跃时离开 hover 退回 idle', async () => {
    const input = options('hover'); input.isHoveringRef.current = true; outside();
    await mount(input);
    expect(input.setIdle).toHaveBeenCalledWith(true); expect(input.setCli).not.toHaveBeenCalled();
  });
  it('视频活动胜出时离开 hover 回落视频态', async () => {
    const input = options('hover'); input.isHoveringRef.current = true; outside();
    useIslandStore.setState({ islandActivities: [{ id: 'video', kind: 'video', relevanceScore: 50, startedAt: 1 }, musicActivity] });
    await mount(input);
    expect(input.setVideo).toHaveBeenCalledOnce(); expect(input.setIdle).not.toHaveBeenCalled();
  });
  it('用户已关闭的活动不参与回落仲裁', async () => {
    const input = options('hover'); input.isHoveringRef.current = true; outside();
    useIslandStore.setState({ islandActivities: [cliActivity, musicActivity], islandDismissedId: 'cli:claude' });
    await mount(input);
    expect(input.setLyrics).toHaveBeenCalledOnce(); expect(input.setCli).not.toHaveBeenCalled();
  });
  it.each(['setPassword'] as const)('认证面板 %s 的离开保护保留状态', async (state) => {
    const input = options(state); input.isHoveringRef.current = true; outside(); await mount(input);
    expect(input.setIdle).not.toHaveBeenCalled(); expect(input.leaveTimerRef.current).toBeNull();
  });
  it.each(['expanded', 'maxExpand'] as const)('%s 离开开关控制退回 idle', async (state) => {
    const input = options(state); outside(); await mount(input);
    expect(input.isHoveringRef.current).toBe(true); expect(input.setIdle).not.toHaveBeenCalled();
    input.expandLeaveIdleRef.current = true; input.maxExpandLeaveIdleRef.current = true; await vi.advanceTimersByTimeAsync(50);
    expect(input.setIdle).toHaveBeenCalledWith(true); expect(input.isHoveringRef.current).toBe(false);
  });
  it('UI锁定清理进入和离开定时器，随后继续检查', async () => {
    const input = options(); input.enterTimerRef.current = setTimeout(vi.fn(), 10000) as unknown as ReturnType<typeof setTimeout>; input.leaveTimerRef.current = setTimeout(vi.fn(), 10000) as unknown as ReturnType<typeof setTimeout>;
    useIslandStore.setState({ uiStateLocked: true }); await mount(input);
    expect(input.enterTimerRef.current).toBeNull(); expect(input.leaveTimerRef.current).toBeNull(); expect(input.setHover).not.toHaveBeenCalled();
    useIslandStore.setState({ uiStateLocked: false }); await vi.advanceTimersByTimeAsync(50); expect(input.setHover).toHaveBeenCalledOnce();
  });
  it('滑块覆盖层取消离开，保持 hover 并禁用穿透', async () => {
    const input = options(); input.leaveTimerRef.current = setTimeout(vi.fn(), 10000) as unknown as ReturnType<typeof setTimeout>; query.mockReturnValue({}); outside(); await mount(input);
    expect(input.leaveTimerRef.current).toBeNull(); expect(input.isHoveringRef.current).toBe(true); expect(input.setIdle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50); expect(browser.api.disableMousePassthrough).toHaveBeenCalledOnce();
  });
  it('重新进入清理离开定时器；已排定进入定时器不会重复安排', async () => {
    const input = options(); input.leaveTimerRef.current = setTimeout(vi.fn(), 10000) as unknown as ReturnType<typeof setTimeout>; input.enterTimerRef.current = setTimeout(vi.fn(), 10000) as unknown as ReturnType<typeof setTimeout>;
    await mount(input); expect(input.leaveTimerRef.current).toBeNull(); expect(input.setHover).not.toHaveBeenCalled();
    outside(); await vi.advanceTimersByTimeAsync(50); expect(input.enterTimerRef.current).toBeNull();
  });
  it('进入回调触发前调用方已进入 hover，回调不重复切换', async () => {
    const input = options(); renderWithHooks(() => useIslandHoverInteraction(input)); runEffects(); await settle();
    input.isHoveringRef.current = true; await vi.advanceTimersByTimeAsync(1); expect(input.setHover).not.toHaveBeenCalled();
  });
  it('离开回调触发前 hover 已清除，回调不重复切换', async () => {
    const input = options('hover'); input.isHoveringRef.current = true; outside();
    renderWithHooks(() => useIslandHoverInteraction(input)); runEffects(); await settle(); input.isHoveringRef.current = false;
    await vi.advanceTimersByTimeAsync(1); expect(input.setIdle).not.toHaveBeenCalled();
  });
  it.each([
    ['paused', false, false, 'idle'], ['timer', true, false, 'running'], ['loading', true, true, 'idle'], ['lyrics', true, false, 'idle'],
  ] as const)('离开 hover 时根据 %s 选择歌词或 idle', async (scenario, isPlaying, lyricsLoading, timerState) => {
    const input = options('hover'); input.isHoveringRef.current = true; outside();
    useIslandStore.setState({ isPlaying, lyricsLoading, syncedLyrics: scenario === 'lyrics' ? [{ time_ms: 0, text: 'Original' }] : null,
      islandActivities: scenario === 'paused' ? [] : [musicActivity],
      timerData: { ...useIslandStore.getState().timerData, state: timerState } });
    await mount(input);
    expect(input.setLyrics).toHaveBeenCalledTimes(scenario === 'loading' || scenario === 'lyrics' ? 1 : 0);
    expect(input.setIdle).toHaveBeenCalledTimes(scenario === 'loading' || scenario === 'lyrics' ? 0 : 1);
  });
  it.each(['same', 'different', 'empty', 'missing'] as const)('离开时翻译状态 %s 通过真实当前歌词比对决定目标', async (mode) => {
    const input = options('hover'); input.isHoveringRef.current = true; outside();
    const lines = mode === 'empty' ? [] : [{ time_ms: 0, text: mode === 'same' ? 'Original' : 'Translated' }];
    useIslandStore.setState({ isPlaying: true, islandActivities: [musicActivity], syncedLyrics: [{ time_ms: 0, text: 'Original' }],
      translationLyrics: { status: 'available', lines: mode === 'missing' ? null : lines } });
    await mount(input);
    expect(input.setLyricsTranslation).toHaveBeenCalledTimes(mode === 'different' ? 1 : 0);
    expect(input.setLyrics).toHaveBeenCalledTimes(mode === 'different' ? 0 : 1);
  });
  it.each([['Song', 1], ['', 0]] as const)('只显示歌名时离开 hover：歌名「%s」决定进入歌词状态且不进入翻译', async (title, lyricsCalls) => {
    const input = options('hover'); input.isHoveringRef.current = true; outside();
    useLyricsDisplayStore.setState({ lyricsEnabled: false });
    useIslandStore.setState({ isPlaying: true, islandActivities: title ? [musicActivity] : [], syncedLyrics: null, mediaInfo: { title, artist: '', album: '', duration_ms: 0 },
      translationLyrics: { status: 'available', lines: [{ time_ms: 0, text: 'Translated' }] } });
    await mount(input);
    expect(input.setLyrics).toHaveBeenCalledTimes(lyricsCalls);
    expect(input.setLyricsTranslation).not.toHaveBeenCalled();
    expect(input.setIdle).toHaveBeenCalledTimes(1 - lyricsCalls);
  });
  it.each([
    ['lyrics', 'hover', true, null, 'lyrics'], ['lyricsTranslation', 'hover', true, 'Translated', 'lyricsTranslation'], ['idle', 'hover', false, null, 'idle'],
    ['lyrics（会话已结束）', 'hover', false, null, 'idle'], ['lyrics（经展开页离开）', 'expanded', true, null, 'lyrics'],
  ] as const)('暂停后从 %s 进入 hover，离开时按仲裁胜者回落', async (from, leaving, session, translated, target) => {
    const input = options(leaving); input.isHoveringRef.current = true; input.expandLeaveIdleRef.current = true; outside();
    useIslandStore.setState({ isPlaying: false, isMusicPlaying: session, hoverReturnLyrics: from !== 'idle', islandActivities: session ? [musicActivity] : [], syncedLyrics: [{ time_ms: 0, text: 'Original' }],
      translationLyrics: translated ? { status: 'available', lines: [{ time_ms: 0, text: translated }] } : null });
    await mount(input);
    expect(input.setLyrics).toHaveBeenCalledTimes(target === 'lyrics' ? 1 : 0);
    expect(input.setLyricsTranslation).toHaveBeenCalledTimes(target === 'lyricsTranslation' ? 1 : 0);
    expect(input.setIdle).toHaveBeenCalledTimes(target === 'idle' ? 1 : 0);
  });
  it('歌词开启但未获取到歌词时离开 hover，以前奏样式进入歌词状态且不进入翻译', async () => {
    const input = options('hover'); input.isHoveringRef.current = true; outside();
    useIslandStore.setState({ isPlaying: true, islandActivities: [musicActivity], syncedLyrics: null, lyricsLoading: false, mediaInfo: { title: 'Song', artist: '', album: '', duration_ms: 0 },
      translationLyrics: { status: 'available', lines: [{ time_ms: 0, text: 'Translated' }] } });
    await mount(input);
    expect(input.setLyrics).toHaveBeenCalledOnce(); expect(input.setLyricsTranslation).not.toHaveBeenCalled(); expect(input.setIdle).not.toHaveBeenCalled();
  });
  it('卸载清理轮询和两类定时器；进行中的定位响应不能改变状态', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof mouse>>) => void;
    mouse.mockImplementationOnce(() => new Promise((accept) => { resolve = accept; }));
    const input = options(); renderWithHooks(() => useIslandHoverInteraction(input)); runEffects(); unmountHooks();
    resolve({ mousePosition: { x: 20, y: 20 }, bounds: { x: 0, y: 0, width: 100, height: 100 } }); await settle();
    expect(input.setHover).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it('卸载已调度的检查、进入和离开定时器', async () => {
    const input = options(); renderWithHooks(() => useIslandHoverInteraction(input)); runEffects(); await settle();
    input.leaveTimerRef.current = setTimeout(vi.fn(), 10000) as unknown as ReturnType<typeof setTimeout>; unmountHooks();
    expect(input.enterTimerRef.current).toBeNull(); expect(input.leaveTimerRef.current).toBeNull(); expect(vi.getTimerCount()).toBe(0);
  });
  it('缺失原生 API 时实际鼠标工具返回窗口外且退出仍可处理', async () => {
    vi.stubGlobal('window', {}); const input = options(); await mount(input); expect(input.setHover).not.toHaveBeenCalled();
  });
});
