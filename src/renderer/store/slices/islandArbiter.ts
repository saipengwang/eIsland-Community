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
 * @file islandArbiter.ts
 * @description 灵动岛多活动统一仲裁器：按相关性评分决定贴合岛体的主活动与两侧分离角标。
 * @author 鸡哥
 */

import type { CliProvider } from '../types';

/** 可参与仲裁的活动类型 */
export type IslandActivityKind = 'cli' | 'video' | 'music';

/** 一个实时活动候选（同一 App 可提交多个，如同提供方的多个会话聚合为一个候选） */
export interface IslandActivity {
  /** 活动唯一标识，如 `cli:claude`、`video`、`music` */
  id: string;
  kind: IslandActivityKind;
  /** CLI 活动的提供方 */
  provider?: CliProvider;
  /** 相关性评分：相对值，由业务重要性赋值，最高者贴合灵动岛 */
  relevanceScore: number;
  /** 活动启动时间戳（毫秒）；同分时先启动者胜 */
  startedAt: number;
}

/** 提交活动时的输入（startedAt 由注册表维护，重复提交不重置） */
export type IslandActivityInput = Omit<IslandActivity, 'startedAt'>;

/**
 * 相关性评分基准表（相对值）：
 * CLI 待审批 100 > CLI 运行 70 > 视频 50 > 音乐 40 > 近期通知 20 > 空闲 0。
 */
export const ISLAND_RELEVANCE = {
  cliWaitingPermission: 100,
  cliRunning: 70,
  video: 50,
  music: 40,
  notification: 20,
  idle: 0,
} as const;

/** minimal 呈现下同时可见的活动上限：1 个贴合岛体 + 2 个分离角标 */
export const MAX_VISIBLE_ISLAND_ACTIVITIES = 3;

/** 仲裁结果 */
export interface IslandArbitration {
  /** 贴合灵动岛的主活动；无候选时为 null */
  primary: IslandActivity | null;
  /** 以圆形/椭圆分离显示在两侧的角标活动（最多 2 个，按排序紧随主活动） */
  detached: IslandActivity[];
  /** 可见活动完整排序（主活动 + 角标，最多 3 个） */
  ordered: IslandActivity[];
}

/**
 * 按「评分降序、同分先启动优先」排序活动；
 * 评分与启动时间都相同时保持注册顺序（稳定排序），即同毫秒内先提交者视为先启动。
 * @param activities - 参与仲裁的活动候选集。
 * @returns 排序后的新数组（不修改入参）。
 */
export function sortIslandActivities(activities: readonly IslandActivity[]): IslandActivity[] {
  return [...activities].sort((a, b) => (
    b.relevanceScore - a.relevanceScore
    || a.startedAt - b.startedAt
  ));
}

/**
 * 统一仲裁：从候选集中选出主活动与分离角标。
 * @param activities - 参与仲裁的活动候选集。
 * @param overrideId - 用户点按角标手动切换的主活动 id；仅当其仍在候选集中时生效，
 *                     其余活动按评分排序依次成为角标。
 * @returns 主活动、角标列表与完整可见排序。
 */
export function resolveIslandTarget(
  activities: readonly IslandActivity[],
  overrideId?: string | null,
): IslandArbitration {
  const sorted = sortIslandActivities(activities);
  if (overrideId) {
    const index = sorted.findIndex((activity) => activity.id === overrideId);
    if (index > 0) {
      const [picked] = sorted.splice(index, 1);
      sorted.unshift(picked);
    }
  }
  const ordered = sorted.slice(0, MAX_VISIBLE_ISLAND_ACTIVITIES);
  return {
    ordered,
    primary: ordered[0] ?? null,
    detached: ordered.slice(1),
  };
}
