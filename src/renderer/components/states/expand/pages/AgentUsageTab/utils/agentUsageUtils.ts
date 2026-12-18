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
 * @file agentUsageUtils.ts
 * @description Agent 用量页与总览额度卡片共用的 token、额度窗口与重置时间格式化工具。
 * @author 鸡哥
 */

import type { AgentUsageRateLimitWindow, DeepSeekBalanceSnapshot, MimoBalanceSnapshot } from '../../../../../../../tauri/types/agentUsage';
import type { AiModelProfile } from '../../../../../../store/types';
import type { Translate } from '../types/agentUsageTypes';

/** 从模型配置中解析出的各服务商余额查询凭据 */
export interface BalanceCredentials {
  /** DeepSeek API Key；无 DeepSeek 配置时为空串 */
  deepseekKey: string;
  /** MiMo API Key；无 MiMo 配置时为空串 */
  mimoKey: string;
}

/**
 * 将 token 数格式化为 K/M/B 紧凑写法。
 * @param value - token 数
 * @returns 紧凑字符串，非正数或非有限值返回 '0'
 */
export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  const units = ['', 'K', 'M', 'B'];
  let scaled = value;
  let index = 0;
  while (scaled >= 1000 && index < units.length - 1) {
    scaled /= 1000;
    index += 1;
  }
  if (index === 0) return String(Math.round(scaled));
  return `${scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(scaled >= 10 ? 1 : 2)}${units[index]}`;
}

/**
 * 将剩余毫秒数格式化为 d/h/m 写法，最少 1 分钟。
 * @param ms - 剩余毫秒数
 * @returns 时长字符串
 */
export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

/**
 * 根据窗口时长生成额度窗口名称。
 * @param windowMinutes - 窗口分钟数
 * @param t - 翻译函数
 * @returns 窗口名称
 */
export function windowLabel(windowMinutes: number | null, t: Translate): string {
  if (windowMinutes === 300) return t('expanded.agentUsage.window.fiveHour', { defaultValue: '5 小时' });
  if (windowMinutes === 10080) return t('expanded.agentUsage.window.weekly', { defaultValue: '每周' });
  if (windowMinutes && windowMinutes > 0) return t('expanded.agentUsage.window.hours', { defaultValue: '{{count}} 小时', count: Math.round(windowMinutes / 60) });
  return t('expanded.agentUsage.window.unknown', { defaultValue: '额度' });
}

/**
 * 根据已用百分比返回警示等级。
 * @param percent - 已用百分比
 * @returns ≥90 为 danger，≥70 为 warn，否则为 null
 */
export function quotaLevel(percent: number): 'danger' | 'warn' | null {
  if (percent >= 90) return 'danger';
  if (percent >= 70) return 'warn';
  return null;
}

/**
 * 生成额度重置提示。
 * @param resetsAt - 重置时间戳（毫秒）
 * @param now - 当前时间戳（毫秒）
 * @param t - 翻译函数
 * @returns 重置提示，无重置时间时为空串
 */
export function resetLabel(resetsAt: number | null, now: number, t: Translate): string {
  if (resetsAt === null) return '';
  if (resetsAt <= now) return t('expanded.agentUsage.resetDone', { defaultValue: '已重置' });
  return t('expanded.agentUsage.resetIn', { defaultValue: '{{time}}后重置', time: formatDuration(resetsAt - now) });
}

/**
 * 计算额度窗口的展示百分比，已过重置时间但日志未刷新时按 0 处理。
 * @param quota - 额度窗口
 * @param now - 当前时间戳（毫秒）
 * @returns 展示用百分比
 */
export function effectivePercent(quota: AgentUsageRateLimitWindow, now: number): number {
  return quota.resetsAt !== null && quota.resetsAt <= now ? 0 : quota.usedPercent;
}

/**
 * 为 DeepSeek 余额金额补充货币符号。
 * @param amount - 接口返回的金额字符串
 * @param currency - 币种代码
 * @returns 带符号的金额，未知币种原样返回
 */
export function formatBalanceAmount(amount: string, currency: string): string {
  if (currency === 'CNY') return `¥${amount}`;
  if (currency === 'USD') return `$${amount}`;
  return amount;
}

/**
 * 计算余额卡片的状态，决定展示提示、错误还是明细。
 * @param balance - 余额快照
 * @param loading - 是否正在查询
 * @param failed - IPC 或响应是否失败
 * @param keyConfigured - 存在对应服务商的 API Key
 * @returns 卡片状态
 */
export function balanceCardState(
  balance: DeepSeekBalanceSnapshot | MimoBalanceSnapshot | null,
  loading: boolean,
  failed: boolean,
  keyConfigured: boolean,
): 'no-key' | 'loading' | 'error' | 'empty' | 'ready' {
  if (!keyConfigured) return 'no-key';
  if (loading && !balance) return 'loading';
  if (failed || balance?.ok === false) return 'error';
  if (!balance?.balances?.length) return 'empty';
  return 'ready';
}

/**
 * 按 API 地址识别服务商并解析各服务商的余额查询凭据。
 * 优先使用已保存模型配置中匹配服务商的 Key，保证切换配置后各服务商余额仍按各自 Key 查询；
 * 未保存任何可识别配置时，退回当前凭据（兼容仅填 Key 的存量用户）。
 * @param config - 当前 AI 凭据与已保存的模型配置列表
 * @param config.apiKey - 当前使用的 API Key
 * @param config.endpoint - 当前 API 地址
 * @param config.modelProfiles - 已保存的模型配置列表
 * @returns DeepSeek 与 MiMo 的余额查询 Key
 */
export function resolveBalanceCredentials(config: {
  apiKey: string;
  endpoint: string;
  modelProfiles: readonly AiModelProfile[];
}): BalanceCredentials {
  const current = { apiKey: config.apiKey.trim(), endpoint: config.endpoint.trim() };
  const candidates = [...config.modelProfiles, current];
  const classify = (endpoint: string): 'deepseek' | 'mimo' | 'other' => {
    const lower = endpoint.toLowerCase();
    if (lower.includes('deepseek')) return 'deepseek';
    if (lower.includes('mimo')) return 'mimo';
    return 'other';
  };
  const findKey = (kind: 'deepseek' | 'mimo'): string => candidates
    .filter((item) => classify(item.endpoint) === kind)
    .map((item) => item.apiKey.trim())
    .find((key) => key.length > 0) ?? '';
  return {
    deepseekKey: findKey('deepseek')
      // 无明确 DeepSeek 配置时退回首个非 MiMo 的 Key，保持旧版"填 Key 即可查"行为。
      || candidates
        .filter((item) => classify(item.endpoint) !== 'mimo')
        .map((item) => item.apiKey.trim())
        .find((key) => key.length > 0)
      || '',
    mimoKey: findKey('mimo'),
  };
}
