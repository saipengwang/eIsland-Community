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
 * @file cliFormatters.ts
 * @description CLI 面板格式化与匹配工具函数
 * @author 鸡哥
 */

import type { CliHookEvent, CliSessionSnapshot } from '../types/types';
import type { CliEventFilter } from '../config/cliFilters';

/**
 * 将时间戳格式化为 HH:MM:SS 时间文本。
 *
 * @param timestamp - 毫秒级时间戳，为 0 或空值时视为无效
 * @returns 格式化后的时间文本；时间戳无效时返回占位符 "--"
 */
export function formatTime(timestamp: number): string {
  if (!timestamp) return '--';
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/**
 * 将 CLI 会话阶段转为可读的本地化标签。
 *
 * @param phase - 会话阶段（等待授权/运行中/已完成/空闲）
 * @param t - i18n 翻译函数
 * @returns 会话阶段的本地化标签文本
 */
export function phaseLabel(phase: CliSessionSnapshot['phase'], t: (key: string, opts?: Record<string, unknown>) => string): string {
  if (phase === 'waiting_permission') return t('maxExpand.cli.phase.waiting', { defaultValue: '等待授权' });
  if (phase === 'running') return t('maxExpand.cli.phase.running', { defaultValue: '运行中' });
  if (phase === 'completed') return t('maxExpand.cli.phase.completed', { defaultValue: '已完成' });
  return t('maxExpand.cli.phase.idle', { defaultValue: '空闲' });
}

/**
 * 将详情项标签键转为本地化文本。
 *
 * @param label - 详情项标签键
 * @param t - i18n 翻译函数
 * @returns 详情项的本地化文本；无对应翻译时返回原始标签
 */
export function detailLabel(label: string, t: (key: string, opts?: Record<string, unknown>) => string): string {
  return t(`maxExpand.cli.detail.${label}`, { defaultValue: label });
}

/**
 * 将事件筛选项转为本地化文本。
 *
 * @param filter - 事件筛选条件
 * @param t - i18n 翻译函数
 * @returns 筛选项的本地化文本；无对应翻译时返回原始筛选值
 */
export function filterLabel(filter: CliEventFilter, t: (key: string, opts?: Record<string, unknown>) => string): string {
  return t(`maxExpand.cli.filters.${filter}`, { defaultValue: filter });
}

/**
 * 将授权事件转为可读的授权项目标签
 * @param event - CLI hook 事件
 * @param t - i18n 翻译函数
 * @returns 授权项目标签文本
 */
export function permissionProjectLabel(event: CliHookEvent, t: (key: string, opts?: Record<string, unknown>) => string): string {
  const project = event.toolName ?? event.toolInputPreview ?? event.summary;
  return t('maxExpand.cli.permissionProject', { project, defaultValue: '授权项目：{{project}}' });
}

/**
 * 判断事件是否匹配当前筛选条件。
 *
 * @param event - CLI hook 事件
 * @param filter - 事件筛选条件，"all" 表示不过滤，"output" 匹配输出类详情项
 * @returns 事件是否匹配筛选条件
 */
export function matchesFilter(event: CliHookEvent, filter: CliEventFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'output') return event.detailItems.some((item) => item.label === 'assistantOutput' || item.label === 'toolResult');
  return event.kind === filter;
}
