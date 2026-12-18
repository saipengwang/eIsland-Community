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
 * @file islandArbiter.test.ts
 * @description 灵动岛多活动仲裁器单元测试：评分优先、同分先启动、minimal 三活动共存与手动切换。
 * @author 鸡哥
 */

import { describe, expect, it } from 'vitest';
import {
  ISLAND_RELEVANCE,
  MAX_VISIBLE_ISLAND_ACTIVITIES,
  resolveIslandTarget,
  sortIslandActivities,
} from '../islandArbiter';
import type { IslandActivity } from '../islandArbiter';

function activity(id: string, relevanceScore: number, startedAt: number): IslandActivity {
  return { id, relevanceScore, startedAt, kind: 'cli' };
}

describe('sortIslandActivities', () => {
  it('按评分降序排序', () => {
    const sorted = sortIslandActivities([
      activity('music', ISLAND_RELEVANCE.music, 1),
      activity('cli:claude', ISLAND_RELEVANCE.cliRunning, 3),
      activity('video', ISLAND_RELEVANCE.video, 2),
    ]);
    expect(sorted.map((item) => item.id)).toEqual(['cli:claude', 'video', 'music']);
  });

  it('同分时先启动的活动排在前面', () => {
    const sorted = sortIslandActivities([
      activity('cli:codex', ISLAND_RELEVANCE.cliRunning, 200),
      activity('cli:claude', ISLAND_RELEVANCE.cliRunning, 100),
    ]);
    expect(sorted.map((item) => item.id)).toEqual(['cli:claude', 'cli:codex']);
  });

  it('评分与启动时间都相同时保持注册顺序（同毫秒先提交者胜）', () => {
    const sorted = sortIslandActivities([
      activity('cli:trae', 70, 100),
      activity('cli:claude', 70, 100),
    ]);
    expect(sorted.map((item) => item.id)).toEqual(['cli:trae', 'cli:claude']);
  });

  it('不修改入参数组', () => {
    const input = [activity('b', 1, 2), activity('a', 2, 1)];
    sortIslandActivities(input);
    expect(input.map((item) => item.id)).toEqual(['b', 'a']);
  });
});

describe('resolveIslandTarget', () => {
  it('无候选时主活动为 null 且无角标', () => {
    const result = resolveIslandTarget([]);
    expect(result.primary).toBeNull();
    expect(result.detached).toEqual([]);
    expect(result.ordered).toEqual([]);
  });

  it('单活动贴合岛体且无角标', () => {
    const only = activity('cli:claude', 70, 1);
    const result = resolveIslandTarget([only]);
    expect(result.primary).toEqual(only);
    expect(result.detached).toEqual([]);
  });

  it('评分最高者贴合灵动岛，其余按序成为两侧角标', () => {
    const result = resolveIslandTarget([
      activity('music', 40, 1),
      activity('cli:claude', 100, 3),
      activity('video', 50, 2),
    ]);
    expect(result.primary?.id).toBe('cli:claude');
    expect(result.detached.map((item) => item.id)).toEqual(['video', 'music']);
  });

  it('同分时最先启动的活动显示在灵动岛', () => {
    const result = resolveIslandTarget([
      activity('cli:codex', 70, 200),
      activity('cli:claude', 70, 100),
      activity('cli:trae', 70, 300),
    ]);
    expect(result.primary?.id).toBe('cli:claude');
    expect(result.detached.map((item) => item.id)).toEqual(['cli:codex', 'cli:trae']);
  });

  it('minimal 呈现最多同时显示 3 个活动，多余候选不显示', () => {
    const result = resolveIslandTarget([
      activity('a', 90, 1),
      activity('b', 80, 2),
      activity('c', 70, 3),
      activity('d', 60, 4),
      activity('e', 50, 5),
    ]);
    expect(result.ordered).toHaveLength(MAX_VISIBLE_ISLAND_ACTIVITIES);
    expect(result.primary?.id).toBe('a');
    expect(result.detached.map((item) => item.id)).toEqual(['b', 'c']);
  });

  it('点按角标手动切换后该活动贴合岛体，原主活动转为角标', () => {
    const result = resolveIslandTarget([
      activity('cli:claude', 100, 1),
      activity('video', 50, 2),
      activity('music', 40, 3),
    ], 'music');
    expect(result.primary?.id).toBe('music');
    expect(result.detached.map((item) => item.id)).toEqual(['cli:claude', 'video']);
  });

  it('手动切换目标不在候选集中时忽略，仍按评分仲裁', () => {
    const result = resolveIslandTarget([
      activity('cli:claude', 100, 1),
      activity('video', 50, 2),
    ], 'ghost');
    expect(result.primary?.id).toBe('cli:claude');
    expect(result.detached.map((item) => item.id)).toEqual(['video']);
  });

  it('手动切换目标已是主活动时结果不变', () => {
    const result = resolveIslandTarget([
      activity('cli:claude', 100, 1),
      activity('video', 50, 2),
    ], 'cli:claude');
    expect(result.primary?.id).toBe('cli:claude');
    expect(result.detached.map((item) => item.id)).toEqual(['video']);
  });

  it('待审批 CLI 评分高于运行中 CLI，抢占贴合位', () => {
    const result = resolveIslandTarget([
      activity('cli:claude', ISLAND_RELEVANCE.cliRunning, 1),
      activity('cli:codex', ISLAND_RELEVANCE.cliWaitingPermission, 2),
    ]);
    expect(result.primary?.id).toBe('cli:codex');
    expect(result.detached.map((item) => item.id)).toEqual(['cli:claude']);
  });
});
