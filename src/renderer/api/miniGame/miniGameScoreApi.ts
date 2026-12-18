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
 * @file miniGameScoreApi.ts
 * @description 小游戏最高分 API 客户端：提交/查询/排行榜 + 失败重试队列。
 * @author 鸡哥
 */

import { request, resolveClientVersion } from '../user/userAccountApi.client';
import { readLocalToken } from '../../utils/userAccount';
import type { UserAccountResult } from '../user/userAccountApi.types';
import type { MiniGameScoreData } from './types/miniGameScoreData';
import type { MiniGameLeaderboardEntry } from './types/miniGameLeaderboardEntry';
import type { MiniGameSubmitPayload } from './types/miniGameSubmitPayload';
import type { MiniGameSessionData } from './types/miniGameSessionData';
import type { LeaderboardRefreshCheckData } from './types/leaderboardRefreshCheckData';

export type {
  MiniGameScoreData,
  MiniGameLeaderboardEntry,
  MiniGameSubmitPayload,
  MiniGameSessionData,
  LeaderboardRefreshCheckData,
};

interface PendingSubmission {
  submitId: string;
  gameId: string;
  payload: MiniGameSubmitPayload;
  clientVersion: string | null;
  createdAt: number;
}

const PENDING_STORAGE_KEY = 'island_mini_game_pending_submissions';
const MAX_PENDING = 50;
const MAX_PENDING_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 提交分数（单次尝试）。
 * @param token - 用户登录令牌，用于鉴权
 * @param gameId - 小游戏标识
 * @param submitId - 本次提交的唯一幂等标识
 * @param payload - 提交的分数载荷（分数、耗时、步数、达成时间、会话与走子轨迹）
 * @param clientVersion - 客户端版本号，可为 null
 * @param traceId - 可选的链路追踪 id
 * @returns 提交结果（成功时数据为 null）
 */
export function submitScore(
  token: string,
  gameId: string,
  submitId: string,
  payload: MiniGameSubmitPayload,
  clientVersion: string | null,
  traceId?: string,
): Promise<UserAccountResult<null>> {
  return request<null>(`/v1/mini-game/score/${encodeURIComponent(gameId)}/submit`, {
    method: 'POST',
    auth: token,
    body: {
      submitId,
      score: payload.score,
      durationMs: payload.durationMs,
      moves: payload.moves,
      achievedAt: payload.achievedAt,
      sessionId: payload.sessionId,
      moveTrace: payload.moveTrace,
      clientVersion: clientVersion ?? undefined,
      traceId: traceId ?? undefined,
    },
  });
}

/**
 * 启动一局小游戏会话。
 * @param token - 用户登录令牌，用于鉴权
 * @param gameId - 小游戏标识
 * @returns 新建会话的数据（含会话 id 等信息）
 */
export function startGameSession(
  token: string,
  gameId: string,
): Promise<UserAccountResult<MiniGameSessionData>> {
  return request<MiniGameSessionData>(`/v1/mini-game/score/${encodeURIComponent(gameId)}/session/start`, {
    method: 'POST',
    auth: token,
  });
}

/**
 * 查询当前用户在指定游戏的最高分。
 * @param token - 用户登录令牌，用于鉴权
 * @param gameId - 小游戏标识
 * @returns 最高分数据，无记录时为 null
 */
export function getMyScore(
  token: string,
  gameId: string,
): Promise<UserAccountResult<MiniGameScoreData | null>> {
  return request<MiniGameScoreData | null>(`/v1/mini-game/score/${encodeURIComponent(gameId)}/my`, {
    method: 'GET',
    auth: token,
  });
}

/**
 * 获取指定游戏排行榜。
 * @param token - 用户登录令牌，用于鉴权
 * @param gameId - 小游戏标识
 * @param limit - 返回条数上限（内部钳制在 1-200，默认 50）
 * @returns 排行榜条目列表
 */
export function getLeaderboard(
  token: string,
  gameId: string,
  limit = 50,
): Promise<UserAccountResult<MiniGameLeaderboardEntry[]>> {
  const safeLimit = Math.max(1, Math.min(limit, 200));
  return request<MiniGameLeaderboardEntry[]>(
    `/v1/mini-game/score/${encodeURIComponent(gameId)}/leaderboard?limit=${safeLimit}`,
    { method: 'GET', auth: token },
  );
}

/**
 * 检查刷新排行榜是否需要验证码。
 * @param token - 用户登录令牌，用于鉴权
 * @param gameId - 小游戏标识
 * @returns 刷新检查结果（是否需要验证码及验证方式）
 */
export function checkLeaderboardRefreshCaptcha(
  token: string,
  gameId: string,
): Promise<UserAccountResult<LeaderboardRefreshCheckData>> {
  return request<LeaderboardRefreshCheckData>(
    `/v1/mini-game/score/${encodeURIComponent(gameId)}/leaderboard/refresh-check`,
    { method: 'POST', auth: token },
  );
}

/**
 * 游戏结束时调用：尝试提交分数，失败则存入重试队列。
 * @param gameId - 小游戏标识
 * @param payload - 提交的分数载荷（分数、耗时、步数、达成时间、会话与走子轨迹）
 * @returns 是否提交成功（false 表示已入队等待重试）。
 */
export async function reportNewBest(gameId: string, payload: MiniGameSubmitPayload): Promise<boolean> {
  const token = readLocalToken();
  if (!token) {
    enqueuePending(gameId, payload);
    return false;
  }
  const submitId = crypto.randomUUID();
  const clientVersion = await resolveClientVersion();
  const result = await submitScore(token, gameId, submitId, payload, clientVersion);
  if (result.ok) {
    return true;
  }
  if (result.code === 400) {
    return false;
  }
  enqueuePending(gameId, payload);
  return false;
}

function readPendingQueue(): PendingSubmission[] {
  try {
    const raw = localStorage.getItem(PENDING_STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writePendingQueue(queue: PendingSubmission[]): void {
  try {
    localStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(queue));
  } catch {
    // ignore
  }
}

async function enqueuePending(gameId: string, payload: MiniGameSubmitPayload): Promise<void> {
  const clientVersion = await resolveClientVersion();
  const entry: PendingSubmission = {
    gameId,
    payload,
    clientVersion,
    submitId: crypto.randomUUID(),
    createdAt: Date.now(),
  };
  const queue = readPendingQueue();
  queue.push(entry);
  if (queue.length > MAX_PENDING) {
    queue.splice(0, queue.length - MAX_PENDING);
  }
  writePendingQueue(queue);
}

let flushing = false;

/**
 * 排空重试队列。应在登录成功/应用启动时调用。
 */
export async function flushPendingSubmissions(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    const token = readLocalToken();
    if (!token) return;
    const queue = readPendingQueue();
    if (queue.length === 0) return;

    const now = Date.now();
    const remaining: PendingSubmission[] = [];
    for (let index = 0; index < queue.length; index += 1) {
      const entry = queue[index];
      if (now - entry.createdAt > MAX_PENDING_AGE_MS) {
        continue;
      }
      const result = await submitScore(
        token,
        entry.gameId,
        entry.submitId,
        entry.payload,
        entry.clientVersion,
      );
      if (!result.ok && result.code !== 400) {
        remaining.push(entry);
      }
    }
    writePendingQueue(remaining);
  } finally {
    flushing = false;
  }
}
