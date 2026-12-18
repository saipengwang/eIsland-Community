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
 * @file pomodoro.ts
 * @description 番茄钟状态转换与格式化工具函数。
 * @author 鸡哥
 */

import type { PomodoroPhase } from './types';

/**
 * 根据当前阶段和已完成计数，计算下一个番茄钟阶段与更新后的计数。工作阶段结束后进入休息阶段（每第 4 个工作阶段后进入长休息，否则短休息），休息阶段结束后回到工作阶段。
 * @param phase - 当前番茄钟阶段
 * @param count - 已完成的工作阶段计数
 * @returns 下一个阶段与更新后的计数
 */
export function advancePomodoroPhase(
  phase: PomodoroPhase,
  count: number,
): { nextPhase: PomodoroPhase; nextCount: number } {
  if (phase === 'work') {
    const nextCount = count + 1;
    const nextPhase: PomodoroPhase = nextCount % 4 === 0 ? 'longBreak' : 'shortBreak';
    return { nextPhase, nextCount };
  }
  return { nextPhase: 'work', nextCount: count };
}

/**
 * 获取番茄钟时间线上下文（前一阶段与下一阶段）。
 * @param phase - 当前番茄钟阶段
 * @param count - 已完成的工作阶段计数
 * @returns 前一阶段（首个工作阶段时为 null）与下一阶段
 */
export function getPomodoroTimeline(
  phase: PomodoroPhase,
  count: number,
): { prev: PomodoroPhase | null; next: PomodoroPhase } {
  if (phase === 'work') {
    const prev: PomodoroPhase | null = count === 0 ? null : count % 4 === 0 ? 'longBreak' : 'shortBreak';
    const nextCount = count + 1;
    const next: PomodoroPhase = nextCount % 4 === 0 ? 'longBreak' : 'shortBreak';
    return { prev, next };
  }
  return { prev: 'work', next: 'work' };
}

/**
 * 将秒数格式化为 mm:ss 字符串（分、秒均补零到两位）。
 * @param seconds - 需要格式化的总秒数
 * @returns 格式化后的 mm:ss 时间字符串
 */
export function fmtPomodoroTime(seconds: number): string {
  const m = Math.floor(seconds / 60).toString().padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}
