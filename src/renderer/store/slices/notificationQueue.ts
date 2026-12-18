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
 * @file notificationQueue.ts
 * @description 通知优先级队列纯函数：通知卡展示期间到达的异类通知入队等待，
 * 按优先级与到达时间排序推进，同类同源通知合并计数，过期与超限时自动清理。
 * @author 鸡哥
 */

import type { NotificationData } from '../types';

/** 队列中的一条待展示通知 */
export interface QueuedNotification {
  data: NotificationData;
  /** 入队时间戳（毫秒），用于过期清理与同优先级排序 */
  enqueuedAt: number;
}

/**
 * 通知类型优先级基准表（相对值）：
 * CLI 会话检测 60 > 更新就绪 50 > 重启确认/可更新 45 > IM 消息 40 >
 * 天气预警 35 > 剪贴板URL/验证码 30 > 默认 25 > Agent 启停 20 > 下载中 15 > 播放源切换 10。
 */
export const NOTIFICATION_PRIORITY: Record<NonNullable<NotificationData['type']>, number> = {
  'cli-session-detected': 60,
  'update-ready': 50,
  'restart-required': 45,
  'update-available': 45,
  'im-message': 40,
  'weather-alert-startup': 35,
  'clipboard-url': 30,
  'verification-code': 30,
  default: 25,
  'external-agent-active': 20,
  'external-agent-stopped': 20,
  'update-downloading': 15,
  'source-switch': 10,
};

/** 队列容量上限：超限时丢弃优先级最低且最旧的条目 */
export const MAX_NOTIFICATION_QUEUE = 8;

/** 队列条目存活时长（毫秒）：超过后视为过期，不再补展示 */
export const NOTIFICATION_QUEUE_TTL_MS = 60_000;

/**
 * 读取通知优先级；未标注类型按默认通知处理。
 * @param data - 通知数据。
 * @returns 优先级分值，越高越先展示。
 */
export function getNotificationPriority(data: NotificationData): number {
  return NOTIFICATION_PRIORITY[data.type ?? 'default'];
}

/**
 * 通知同源标识：类型 + 来源（Agent 名 / CLI 提供方 / 播放源 / 图标）。
 * @param data - 通知数据。
 * @returns 用于同类合并判定的标识串。
 */
export function notificationIdentityKey(data: NotificationData): string {
  return [
    data.type ?? 'default',
    data.agentName ?? data.cliProvider ?? data.sourceAppId ?? data.icon ?? '',
  ].join('|');
}

/**
 * 合并同槽位通知：标题正文与来源完全一致时仅刷新内容保留计数，
 * 否则视为新一条同类通知，合并计数加一（首条计 1）。
 * @param current - 槽位中已有的通知。
 * @param incoming - 新到达的通知。
 * @returns 合并后的通知数据（以新内容为准）。
 */
export function mergeNotificationData(current: NotificationData, incoming: NotificationData): NotificationData {
  const sameContent = current.title === incoming.title
    && current.body === incoming.body
    && notificationIdentityKey(current) === notificationIdentityKey(incoming);
  if (sameContent) return { ...incoming, mergedCount: current.mergedCount };
  return { ...incoming, mergedCount: (current.mergedCount ?? 1) + 1 };
}

/**
 * 清理过期队列条目。
 * @param queue - 当前队列。
 * @param now - 当前时间戳（毫秒）。
 * @returns 未过期的条目（保持原顺序，不修改入参）。
 */
export function purgeExpiredNotifications(queue: readonly QueuedNotification[], now: number): QueuedNotification[] {
  return queue.filter((item) => now - item.enqueuedAt < NOTIFICATION_QUEUE_TTL_MS);
}

/**
 * 按「优先级降序、同优先级先入队优先」排序队列。
 * @param queue - 当前队列。
 * @returns 排序后的新数组（不修改入参）。
 */
export function sortNotificationQueue(queue: readonly QueuedNotification[]): QueuedNotification[] {
  return [...queue].sort((a, b) => (
    getNotificationPriority(b.data) - getNotificationPriority(a.data)
    || a.enqueuedAt - b.enqueuedAt
  ));
}

/**
 * 通知入队：先清理过期条目；同源（同类型同来源）槽位就地合并替换，
 * 否则追加；超出容量上限时丢弃优先级最低且最旧的条目。
 * @param queue - 当前队列。
 * @param data - 新到达的通知。
 * @param now - 当前时间戳（毫秒）。
 * @returns 入队后的新队列（不修改入参）。
 */
export function enqueueNotification(
  queue: readonly QueuedNotification[],
  data: NotificationData,
  now: number,
): QueuedNotification[] {
  const alive = purgeExpiredNotifications(queue, now);
  const incomingKey = notificationIdentityKey(data);
  const existingIndex = alive.findIndex((item) => notificationIdentityKey(item.data) === incomingKey);
  const entry: QueuedNotification = existingIndex >= 0
    ? { data: mergeNotificationData(alive[existingIndex].data, data), enqueuedAt: now }
    : { data, enqueuedAt: now };
  const next = existingIndex >= 0
    ? alive.map((item, index) => (index === existingIndex ? entry : item))
    : [...alive, entry];
  if (next.length <= MAX_NOTIFICATION_QUEUE) return next;
  // 超限淘汰：按「优先级升序、同优先级最旧优先」选出要丢弃的条目，保留其余条目的原有顺序。
  const evictOrder = [...next].sort((a, b) => (
    getNotificationPriority(a.data) - getNotificationPriority(b.data)
    || a.enqueuedAt - b.enqueuedAt
  ));
  const evicted = new Set(evictOrder.slice(0, next.length - MAX_NOTIFICATION_QUEUE));
  return next.filter((item) => !evicted.has(item));
}
