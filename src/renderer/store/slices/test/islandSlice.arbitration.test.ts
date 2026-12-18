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
 * @file islandSlice.arbitration.test.ts
 * @description 多活动统一仲裁在 store 层的驱动测试：提交/撤回/点按提升/主动关闭与 minimal 角标。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as notificationSound from '../../../utils/audio/notificationSound';
import createIslandSlice, { ISLAND_SOFT_PIN_MS } from '../islandSlice';
import { ISLAND_RELEVANCE } from '../islandArbiter';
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

describe('createIslandSlice 多活动仲裁', () => {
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

  const cli = (provider: 'claude' | 'codex' | 'trae' | 'dsh' | 'qoder', score: number) => ({
    provider, id: `cli:${provider}`, kind: 'cli' as const, relevanceScore: score,
  });
  const video = { id: 'video', kind: 'video' as const, relevanceScore: ISLAND_RELEVANCE.video };
  const music = { id: 'music', kind: 'music' as const, relevanceScore: ISLAND_RELEVANCE.music };

  it('提交活动从空闲态驱动上岛并记录注册表', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));

    expect(store.getState().state).toBe('cli');
    expect(store.getState().cliProvider).toBe('claude');
    expect(store.getState().islandActivities).toHaveLength(1);
    expect(store.getState().islandActivities[0].startedAt).toBe(1_000);
    expect(store.getState().detachedIslandActivities).toHaveLength(0);
  });

  it('同分时先启动的活动贴合岛体，后启动的成为角标', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    now = 2_000;
    store.getState().submitIslandActivity(cli('codex', ISLAND_RELEVANCE.cliRunning));

    expect(store.getState().state).toBe('cli');
    expect(store.getState().cliProvider).toBe('claude');
    expect(store.getState().detachedIslandActivities.map((activity) => activity.id)).toEqual(['cli:codex']);
    expect(api.setIslandDetachedCount).toHaveBeenLastCalledWith(1);
  });

  it('高分活动抢占岛体，原主活动退为角标', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(music);
    expect(store.getState().state).toBe('lyrics');
    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliWaitingPermission));

    expect(store.getState().state).toBe('cli');
    expect(store.getState().detachedIslandActivities.map((activity) => activity.id)).toEqual(['music']);
  });

  it('同 id 重复提交保留启动时间，仅更新评分', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    now = 9_000;
    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliWaitingPermission));

    const [activity] = store.getState().islandActivities;
    expect(activity.startedAt).toBe(1_000);
    expect(activity.relevanceScore).toBe(ISLAND_RELEVANCE.cliWaitingPermission);
  });

  it('最多 3 个可见活动：1 个贴合岛体 + 2 个角标', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    now = 2_000;
    store.getState().submitIslandActivity(video);
    now = 3_000;
    store.getState().submitIslandActivity(music);
    now = 4_000;
    store.getState().submitIslandActivity(cli('codex', ISLAND_RELEVANCE.cliRunning));

    expect(store.getState().detachedIslandActivities.map((activity) => activity.id)).toEqual(['cli:codex', 'video']);
    expect(api.setIslandDetachedCount).toHaveBeenLastCalledWith(2);
  });

  it('撤回主活动后回落到次优活动', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().submitIslandActivity(music);
    store.getState().retractIslandActivity('cli:claude');

    expect(store.getState().state).toBe('lyrics');
    expect(store.getState().islandActivities.map((activity) => activity.id)).toEqual(['music']);
    expect(store.getState().detachedIslandActivities).toHaveLength(0);
    expect(api.setIslandDetachedCount).toHaveBeenLastCalledWith(0);
  });

  it('撤回最后一个活动回到空闲态；撤回不存在的活动无副作用', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(music);
    store.getState().retractIslandActivity('music');
    expect(store.getState().state).toBe('idle');

    const before = store.getState();
    store.getState().retractIslandActivity('missing');
    expect(store.getState()).toBe(before);
  });

  it('点按角标提升为主活动并覆盖评分排序', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().submitIslandActivity(music);
    store.getState().promoteIslandActivity('music');

    expect(store.getState().state).toBe('lyrics');
    expect(store.getState().islandPrimaryOverrideId).toBe('music');
    expect(store.getState().detachedIslandActivities.map((activity) => activity.id)).toEqual(['cli:claude']);
  });

  it('新活动提交清除手动覆盖；软 pin 窗口内不被抢占，过期后回到评分仲裁', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().submitIslandActivity(music);
    store.getState().promoteIslandActivity('music');
    store.getState().submitIslandActivity(video);

    expect(store.getState().islandPrimaryOverrideId).toBeNull();
    // 软 pin 保护窗口内音乐仍是主活动，新视频活动不抢占。
    expect(store.getState().state).toBe('lyrics');

    now += ISLAND_SOFT_PIN_MS + 1;
    store.getState().submitIslandActivity({ ...video, relevanceScore: ISLAND_RELEVANCE.video + 1 });
    expect(store.getState().state).toBe('cli');
  });

  it('主动关闭主活动后抑制同一活动自动重拉', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().dismissIslandPrimary();
    expect(store.getState().state).toBe('idle');
    expect(store.getState().islandDismissedId).toBe('cli:claude');

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliWaitingPermission));
    expect(store.getState().state).toBe('idle');

    // 活动结束撤回后清除抑制，新活动可再次上岛。
    store.getState().retractIslandActivity('cli:claude');
    expect(store.getState().islandDismissedId).toBeNull();
    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    expect(store.getState().state).toBe('cli');
  });

  it('expanded 等交互页不被仲裁抢占，但注册表照常更新', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().setExpanded();
    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));

    expect(store.getState().state).toBe('expanded');
    expect(store.getState().islandActivities).toHaveLength(1);
  });

  it('通知卡期间重复提交同一胜者不打断，胜者变化才驱动', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().setNotification({ title: 't', body: 'b' });
    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    expect(store.getState().state).toBe('notification');

    store.getState().submitIslandActivity(cli('codex', ISLAND_RELEVANCE.cliWaitingPermission));
    expect(store.getState().state).toBe('cli');
    expect(store.getState().cliProvider).toBe('codex');
  });

  it('CLI 胜者提供方变化时切换提供方再上岛', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().submitIslandActivity(cli('trae', ISLAND_RELEVANCE.cliWaitingPermission));

    expect(store.getState().state).toBe('cli');
    expect(store.getState().cliProvider).toBe('trae');
  });

  it('视频胜者进入视频态；低分音乐不抢占视频', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(video);
    expect(store.getState().state).toBe('video');
    store.getState().submitIslandActivity(music);
    expect(store.getState().state).toBe('video');
    expect(store.getState().detachedIslandActivities.map((activity) => activity.id)).toEqual(['music']);
  });

  it('提升不存在的活动无副作用；强制提升可越过空闲抑制', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(music);
    store.getState().dismissIslandPrimary();
    const before = store.getState();
    store.getState().promoteIslandActivity('missing');
    expect(store.getState()).toBe(before);

    store.getState().promoteIslandActivity('music');
    expect(store.getState().state).toBe('lyrics');
    expect(store.getState().islandDismissedId).toBeNull();
  });

  it('通知关闭回落仲裁：胜者未变也强制离开通知卡', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().submitIslandActivity(music);
    store.getState().setNotification({ title: 't', body: 'b' });
    store.getState().settleIslandArbitration();

    expect(store.getState().state).toBe('cli');
    expect(store.getState().detachedIslandActivities.map((activity) => activity.id)).toEqual(['music']);
  });

  it('回落仲裁排除用户已关闭的活动', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().submitIslandActivity(music);
    store.getState().dismissIslandPrimary();
    store.getState().setNotification({ title: 't', body: 'b' });
    store.getState().settleIslandArbitration();

    expect(store.getState().state).toBe('lyrics');
    expect(store.getState().islandActivities.map((activity) => activity.id)).toEqual(['music']);
    expect(store.getState().detachedIslandActivities).toHaveLength(0);
  });

  it('回落仲裁清除指向已关闭活动的覆盖偏好', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().submitIslandActivity(music);
    store.getState().promoteIslandActivity('music');
    store.getState().dismissIslandPrimary();
    store.getState().setNotification({ title: 't', body: 'b' });
    store.getState().settleIslandArbitration();

    expect(store.getState().islandPrimaryOverrideId).toBeNull();
    expect(store.getState().state).toBe('cli');
  });

  it('无活跃活动时回落空闲；交互页不回落', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().setNotification({ title: 't', body: 'b' });
    store.getState().settleIslandArbitration();
    expect(store.getState().state).toBe('idle');

    store.getState().submitIslandActivity(music);
    store.getState().setExpanded();
    store.getState().settleIslandArbitration();
    expect(store.getState().state).toBe('expanded');
  });

  it('硬固定后高分活动不抢占，解除固定恢复评分仲裁', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().toggleIslandPin();
    expect(store.getState().islandPinnedId).toBe('cli:claude');

    store.getState().submitIslandActivity(cli('codex', ISLAND_RELEVANCE.cliWaitingPermission));
    expect(store.getState().state).toBe('cli');
    expect(store.getState().cliProvider).toBe('claude');
    expect(store.getState().detachedIslandActivities.map((activity) => activity.id)).toContain('cli:codex');

    store.getState().toggleIslandPin();
    expect(store.getState().islandPinnedId).toBeNull();
    expect(store.getState().cliProvider).toBe('codex');
  });

  it('软 pin 保护手动切换的提供方，过期后恢复评分仲裁', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliWaitingPermission));
    store.getState().softPinIslandActivity('cli:codex');
    store.getState().submitIslandActivity(cli('codex', ISLAND_RELEVANCE.cliRunning));
    expect(store.getState().cliProvider).toBe('codex');

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliWaitingPermission));
    expect(store.getState().cliProvider).toBe('codex');

    now += ISLAND_SOFT_PIN_MS + 1;
    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliWaitingPermission));
    expect(store.getState().cliProvider).toBe('claude');
  });

  it('活动撤回释放指向它的硬固定与软 pin', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().toggleIslandPin();
    store.getState().retractIslandActivity('cli:claude');
    expect(store.getState().islandPinnedId).toBeNull();
    expect(store.getState().state).toBe('idle');

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().submitIslandActivity(music);
    store.getState().promoteIslandActivity('music');
    store.getState().retractIslandActivity('music');
    expect(store.getState().islandSoftPin).toBeNull();
    expect(store.getState().state).toBe('cli');
  });

  it('关闭主活动以生效胜者为抑制目标并释放硬固定', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().toggleIslandPin();
    store.getState().dismissIslandPrimary();

    expect(store.getState().islandDismissedId).toBe('cli:claude');
    expect(store.getState().islandPinnedId).toBeNull();
    expect(store.getState().state).toBe('idle');
  });

  it('点按角标提升清除硬固定并改写为软 pin', () => {
    const store = createSliceState(createIslandSlice);

    store.getState().submitIslandActivity(cli('claude', ISLAND_RELEVANCE.cliRunning));
    store.getState().toggleIslandPin();
    store.getState().submitIslandActivity(music);
    store.getState().promoteIslandActivity('music');

    expect(store.getState().islandPinnedId).toBeNull();
    expect(store.getState().islandSoftPin?.id).toBe('music');
    expect(store.getState().state).toBe('lyrics');
  });
});
