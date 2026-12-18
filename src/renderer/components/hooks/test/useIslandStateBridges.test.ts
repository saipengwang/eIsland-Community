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
 * @file useIslandStateBridges.test.ts
 * @description 音乐/视频上岛提交统一仲裁与歌词翻译升降级、语音输入桥接测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lifecycleHooks, renderWithHooks, resetLifecycle, runEffects, unmountHooks } from '../../components/test/contentLifecycleHarness';
import { hookMocks } from '../../test/elementHarness';
import useIslandStateBridges from '../useIslandStateBridges';
import { ISLAND_RELEVANCE } from '../../../store/slices/islandArbiter';
import type { IslandState } from '../useDynamicIslandShell';
import type { SyncedLyricLine, TimerState } from '../../../store/types';
import type { TranslationLyricsResult } from '../../../api/lyrics/lrcApi';

/** 岛 store 叶边界：选择器直接求值，提交/撤回为可观察间谍，仲裁本身由 store 测试覆盖。 */
const io = vi.hoisted(() => ({
  state: 'idle',
  syncedLyrics: null as SyncedLyricLine[] | null,
  translationLyrics: null as TranslationLyricsResult | null,
  currentPositionMs: 0,
  mediaInfo: { title: '' },
  uiStateLocked: false,
  videoInfo: null as { title: string; isPlaying?: boolean } | null,
  submitIslandActivity: vi.fn(),
  retractIslandActivity: vi.fn(),
}));
const lyricsDisplay = vi.hoisted(() => ({ lyricsEnabled: true }));
const boundary = vi.hoisted(() => ({
  settingsListeners: [] as Array<(channel: string, value: unknown) => void>,
  voiceListeners: [] as Array<(active: boolean) => void>,
}));
vi.mock('../../../store/isLandStore', () => {
  const store = (selector: (state: typeof io) => unknown) => selector(io);
  store.getState = () => io;
  return { default: store };
});
vi.mock('../../../store/lyricsDisplayStore', () => ({
  useLyricsDisplayStore: (selector: (state: typeof lyricsDisplay) => unknown) => selector(lyricsDisplay),
  subscribeLyricsEnabled: vi.fn(() => () => {}),
}));
vi.mock('react', async (load) => ({ ...(await load<typeof import('react')>()), ...hookMocks, ...lifecycleHooks }));
vi.hoisted(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: { hostname: 'localhost' },
    api: {
      musicLyricsTranslationEnabledGet: vi.fn(() => Promise.resolve(true)),
      musicIslandEnabledGet: vi.fn(() => Promise.resolve(true)),
      videoIslandEnabledGet: vi.fn(() => Promise.resolve(true)),
      onSettingsChanged: vi.fn((listener: (channel: string, value: unknown) => void) => {
        boundary.settingsListeners.push(listener);
        return () => { boundary.settingsListeners = boundary.settingsListeners.filter((item) => item !== listener); };
      }),
      onAgentVoiceInputState: vi.fn((listener: (active: boolean) => void) => {
        boundary.voiceListeners.push(listener);
        return () => { boundary.voiceListeners = boundary.voiceListeners.filter((item) => item !== listener); };
      }),
    },
  }));
});

const availableTranslation: TranslationLyricsResult = {
  status: 'available',
  lines: [{ time_ms: 0, text: 'translated line' }],
};
const syncedLyrics: SyncedLyricLine[] = [{ time_ms: 0, text: '当前歌词', duration_ms: 1000 }];

interface BridgeOptions {
  state: IslandState;
  timerState: TimerState;
  isPlaying: boolean;
  syncedLyrics: SyncedLyricLine[] | null;
  lyricsLoading: boolean;
  translationLyrics: TranslationLyricsResult | null;
  setLyrics: ReturnType<typeof vi.fn<() => void>>;
  setLyricsTranslation: ReturnType<typeof vi.fn<() => void>>;
  setAgentVoiceInput: ReturnType<typeof vi.fn<() => void>>;
  setIdle: ReturnType<typeof vi.fn<() => void>>;
}

function defaultOptions(): BridgeOptions {
  return {
    state: 'idle',
    timerState: 'idle',
    isPlaying: false,
    syncedLyrics: null,
    lyricsLoading: false,
    translationLyrics: null,
    setLyrics: vi.fn<() => void>(),
    setLyricsTranslation: vi.fn<() => void>(),
    setAgentVoiceInput: vi.fn<() => void>(),
    setIdle: vi.fn<() => void>(),
  };
}

/**
 * 提交真实 Hook 并执行 effect；返回可修改后重渲染的选项对象。
 * @param overrides - 覆盖默认选项的字段。
 * @returns 本次渲染使用的选项对象。
 */
function mount(overrides: Partial<BridgeOptions> = {}): BridgeOptions {
  const options = { ...defaultOptions(), ...overrides };
  renderWithHooks(() => useIslandStateBridges(options));
  runEffects();
  return options;
}

/**
 * 修改选项或 store 后重渲染并执行依赖变化的 effect。
 * @param options - 重渲染使用的选项对象。
 */
function rerender(options: BridgeOptions): void {
  renderWithHooks(() => useIslandStateBridges(options));
  runEffects();
}

/** 推进设置读取的 Promise 链。 */
async function settle(): Promise<void> {
  for (let index = 0; index < 6; index++) {
    // eslint-disable-next-line no-await-in-loop -- 逐轮推进实际 Promise 链。
    await Promise.resolve();
  }
}

beforeEach(() => {
  resetLifecycle();
  io.state = 'idle'; io.syncedLyrics = null; io.translationLyrics = null; io.currentPositionMs = 0;
  io.mediaInfo = { title: '' }; io.uiStateLocked = false; io.videoInfo = null;
  io.submitIslandActivity.mockClear(); io.retractIslandActivity.mockClear();
  lyricsDisplay.lyricsEnabled = true;
  boundary.settingsListeners = []; boundary.voiceListeners = [];
});
afterEach(() => { unmountHooks(); });

describe('视频上岛仲裁提交', () => {
  it('视频源存在且计时器空闲时提交视频候选', () => {
    io.videoInfo = { title: '视频' };
    mount();
    expect(io.submitIslandActivity).toHaveBeenCalledWith({ id: 'video', kind: 'video', relevanceScore: ISLAND_RELEVANCE.video });
    expect(io.retractIslandActivity).not.toHaveBeenCalledWith('video');
  });

  it('无视频源时撤回视频候选', () => {
    mount();
    expect(io.retractIslandActivity).toHaveBeenCalledWith('video');
    expect(io.submitIslandActivity).not.toHaveBeenCalled();
  });

  it('计时器非空闲时撤回视频候选', () => {
    io.videoInfo = { title: '视频' };
    mount({ timerState: 'running' });
    expect(io.retractIslandActivity).toHaveBeenCalledWith('video');
    expect(io.submitIslandActivity).not.toHaveBeenCalled();
  });

  it('UI 锁定时不提交视频候选', () => {
    io.videoInfo = { title: '视频' };
    io.uiStateLocked = true;
    mount();
    expect(io.submitIslandActivity).not.toHaveBeenCalled();
  });

  it('设置广播关闭视频上岛后撤回候选', async () => {
    io.videoInfo = { title: '视频' };
    const options = mount();
    await settle();
    io.submitIslandActivity.mockClear();
    boundary.settingsListeners.forEach((listener) => listener('video:island-enabled', false));
    rerender(options);
    expect(io.retractIslandActivity).toHaveBeenCalledWith('video');
    expect(io.submitIslandActivity).not.toHaveBeenCalled();
  });
});

describe('视频暂停宽限期下岛', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('暂停后宽限期内保留候选，满 1 分钟才下岛', () => {
    io.videoInfo = { title: '视频', isPlaying: false };
    mount();
    expect(io.submitIslandActivity).toHaveBeenCalledWith({ id: 'video', kind: 'video', relevanceScore: ISLAND_RELEVANCE.video });
    vi.advanceTimersByTime(59_999);
    expect(io.retractIslandActivity).not.toHaveBeenCalledWith('video');
    vi.advanceTimersByTime(1);
    expect(io.retractIslandActivity).toHaveBeenCalledWith('video');
  });

  it('宽限期内恢复播放则不下岛', () => {
    io.videoInfo = { title: '视频', isPlaying: false };
    const options = mount();
    vi.advanceTimersByTime(30_000);
    io.videoInfo = { title: '视频', isPlaying: true };
    rerender(options);
    vi.advanceTimersByTime(60_000);
    expect(io.retractIslandActivity).not.toHaveBeenCalledWith('video');
  });

  it('播放中不启动暂停计时，持续保留候选', () => {
    io.videoInfo = { title: '视频', isPlaying: true };
    mount();
    vi.advanceTimersByTime(120_000);
    expect(io.retractIslandActivity).not.toHaveBeenCalledWith('video');
  });
});

describe('音乐上岛仲裁提交', () => {
  it('播放中且有歌词行时提交音乐候选', () => {
    mount({ syncedLyrics, isPlaying: true });
    expect(io.submitIslandActivity).toHaveBeenCalledWith({ id: 'music', kind: 'music', relevanceScore: ISLAND_RELEVANCE.music });
  });

  it('暂停时撤回音乐候选', () => {
    const options = mount({ syncedLyrics, isPlaying: true });
    io.submitIslandActivity.mockClear();
    options.isPlaying = false;
    rerender(options);
    expect(io.retractIslandActivity).toHaveBeenCalledWith('music');
  });

  it('歌词关闭但有歌名时仍提交音乐候选（歌名模式）', () => {
    lyricsDisplay.lyricsEnabled = false;
    io.mediaInfo = { title: '歌名' };
    mount({ isPlaying: true });
    expect(io.submitIslandActivity).toHaveBeenCalledWith({ id: 'music', kind: 'music', relevanceScore: ISLAND_RELEVANCE.music });
  });

  it('歌词加载中视为有歌词行', () => {
    mount({ isPlaying: true, lyricsLoading: true });
    expect(io.submitIslandActivity).toHaveBeenCalledWith({ id: 'music', kind: 'music', relevanceScore: ISLAND_RELEVANCE.music });
  });

  it('设置广播关闭音乐上岛后撤回候选', async () => {
    const options = mount({ syncedLyrics, isPlaying: true });
    await settle();
    io.submitIslandActivity.mockClear();
    boundary.settingsListeners.forEach((listener) => listener('music:island-enabled', false));
    rerender(options);
    expect(io.retractIslandActivity).toHaveBeenCalledWith('music');
  });
});

describe('歌词翻译升降级', () => {
  it('歌词态翻译可用且与原文不同时升级到翻译态', () => {
    io.syncedLyrics = syncedLyrics;
    io.translationLyrics = availableTranslation;
    const options = mount({ syncedLyrics, state: 'lyrics', translationLyrics: availableTranslation });
    expect(options.setLyricsTranslation).toHaveBeenCalledOnce();
  });

  it('当前歌词与翻译一致时保持歌词态', () => {
    const identical: SyncedLyricLine[] = [{ time_ms: 0, text: 'translated line', duration_ms: 1000 }];
    io.syncedLyrics = identical;
    io.translationLyrics = availableTranslation;
    const options = mount({ state: 'lyrics', syncedLyrics: identical, translationLyrics: availableTranslation });
    expect(options.setLyricsTranslation).not.toHaveBeenCalled();
  });

  it('翻译关闭时从翻译态回退到歌词态', async () => {
    const options = mount({ state: 'lyricsTranslation' });
    await settle();
    boundary.settingsListeners.forEach((listener) => listener('music:lyrics-translation-enabled', false));
    rerender(options);
    expect(options.setLyrics).toHaveBeenCalledOnce();
  });
});

describe('语音输入桥接', () => {
  it('语音激活时进入语音输入态，展开页不抢占', () => {
    const options = mount();
    boundary.voiceListeners.forEach((listener) => listener(true));
    expect(options.setAgentVoiceInput).toHaveBeenCalledOnce();
    options.setAgentVoiceInput.mockClear();
    options.state = 'maxExpand';
    rerender(options);
    boundary.voiceListeners.forEach((listener) => listener(true));
    expect(options.setAgentVoiceInput).not.toHaveBeenCalled();
  });

  it('语音结束且当前为语音输入态时回到空闲', () => {
    const options = mount({ state: 'agentVoiceInput' });
    boundary.voiceListeners.forEach((listener) => listener(false));
    expect(options.setIdle).toHaveBeenCalledWith(true);
  });
});
