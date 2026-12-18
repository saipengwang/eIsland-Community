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
 * @file islandSlice.notificationQueue.test.ts
 * @description 通知优先级队列在 store 层的行为测试：同类合并、异类入队、按优先级推进与空队列回落仲裁。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as notificationSound from '../../../utils/audio/notificationSound';
import createIslandSlice from '../islandSlice';
import { ISLAND_RELEVANCE } from '../islandArbiter';
import { NOTIFICATION_QUEUE_TTL_MS } from '../notificationQueue';
import type { StateCreator } from 'zustand';

type IslandState = ReturnType<typeof createIslandSlice>;

function createSliceState(creator: StateCreator<IslandState, [], [], IslandState>): { getState: () => IslandState } {
  let state = {} as IslandState;
  const setState = (updater: Partial<IslandState> | ((prev: IslandState) => Partial<IslandState>)) => {
    const patch = typeof updater === 'function' ? updater(state) : updater;
    state = { ...state, ...patch };
  };
  state = creator(setState, (() => state), {} as never);
  return { getState: () => state };
}

describe('createIslandSlice 通知优先级队列', () => {
  const storage = new Map<string, string>();
  const api = {
    collapseWindow: vi.fn(),
    enableMousePassthrough: vi.fn(),
    expandWindow: vi.fn(),
    disableMousePassthrough: vi.fn(),
    expandWindowFull: vi.fn(),
    expandWindowSettings: vi.fn(),
    expandWindowLyrics: vi.fn(),
    expandWindowLyricsTranslation: vi.fn(),
    expandWindowNotification: vi.fn(),
    setIslandDetachedCount: vi.fn(),
  };
  let now = 1_000;

  beforeEach(() => {
    storage.clear();
    now = 1_000;
    Object.values(api).forEach((mock) => mock.mockReset());
    vi.spyOn(notificationSound, 'playNotificationSoundOnce').mockImplementation(() => {});
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    Object.defineProperty(globalThis, 'window', {
      value: {
        api,
        location: { pathname: '/index.html' },
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        },
      },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const cli = { provider: 'claude' as const, id: 'cli:claude', kind: 'cli' as const, relevanceScore: ISLAND_RELEVANCE.cliRunning };

  it('非通知态直接展示通知，队列为空', () => {
    const store = createSliceState(createIslandSlice);
    store.getState().setNotification({ title: 't', body: 'b' });
    expect(store.getState().state).toBe('notification');
    expect(store.getState().notification.title).toBe('t');
    expect(store.getState().notificationQueue).toHaveLength(0);
  });

  it('通知卡期间同类通知就地合并：新内容计数加一，重复内容保留计数', () => {
    const store = createSliceState(createIslandSlice);
    store.getState().setNotification({ title: 't', body: 'b' });
    store.getState().setNotification({ title: 't', body: 'b2' });
    expect(store.getState().notification.body).toBe('b2');
    expect(store.getState().notification.mergedCount).toBe(2);
    store.getState().setNotification({ title: 't', body: 'b2' });
    expect(store.getState().notification.mergedCount).toBe(2);
    expect(store.getState().notificationQueue).toHaveLength(0);
    expect(store.getState().state).toBe('notification');
  });

  it('通知卡期间异类通知入队等待，不打断当前卡片', () => {
    const store = createSliceState(createIslandSlice);
    store.getState().setNotification({ title: 't', body: 'b' });
    store.getState().setNotification({ title: 'im', body: 'msg', type: 'im-message' });
    expect(store.getState().notification.title).toBe('t');
    expect(store.getState().notificationQueue).toHaveLength(1);
    expect(store.getState().notificationQueue[0].data.type).toBe('im-message');
  });

  it('关闭通知按优先级推进队列，队列清空后回落仲裁', () => {
    const store = createSliceState(createIslandSlice);
    store.getState().setNotification({ title: 't', body: 'b' });
    now = 2_000;
    store.getState().setNotification({ title: 'im', body: 'msg', type: 'im-message' });
    now = 3_000;
    store.getState().setNotification({ title: 'ready', body: 'v2', type: 'update-ready' });

    store.getState().dismissNotification();
    expect(store.getState().state).toBe('notification');
    expect(store.getState().notification.type).toBe('update-ready');
    expect(store.getState().notificationQueue).toHaveLength(1);

    store.getState().dismissNotification();
    expect(store.getState().notification.type).toBe('im-message');
    expect(store.getState().notificationQueue).toHaveLength(0);

    store.getState().dismissNotification();
    expect(store.getState().state).toBe('idle');
  });

  it('队列清空后回落到仍活跃的最高分活动', () => {
    const store = createSliceState(createIslandSlice);
    store.getState().submitIslandActivity(cli);
    store.getState().setNotification({ title: 't', body: 'b' });
    store.getState().dismissNotification();
    expect(store.getState().state).toBe('cli');
    expect(store.getState().cliProvider).toBe('claude');
  });

  it('过期队列条目不再补展示，直接回落仲裁', () => {
    const store = createSliceState(createIslandSlice);
    store.getState().setNotification({ title: 't', body: 'b' });
    store.getState().setNotification({ title: 'im', body: 'msg', type: 'im-message' });
    now = 1_000 + NOTIFICATION_QUEUE_TTL_MS + 10;
    store.getState().dismissNotification();
    expect(store.getState().state).toBe('idle');
    expect(store.getState().notificationQueue).toHaveLength(0);
  });

  it('UI 锁定时非通知态不展示也不入队', () => {
    const store = createSliceState(createIslandSlice);
    store.getState().toggleUiStateLock();
    store.getState().setNotification({ title: 't', body: 'b' });
    expect(store.getState().state).toBe('idle');
    expect(store.getState().notificationQueue).toHaveLength(0);
  });
});
