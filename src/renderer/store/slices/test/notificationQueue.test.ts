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
 * @file notificationQueue.test.ts
 * @description 通知优先级队列纯函数测试：优先级排序、过期清理、同源合并与容量上限。
 * @author 鸡哥
 */

import { describe, expect, it } from 'vitest';
import {
  MAX_NOTIFICATION_QUEUE,
  NOTIFICATION_QUEUE_TTL_MS,
  enqueueNotification,
  getNotificationPriority,
  mergeNotificationData,
  notificationIdentityKey,
  purgeExpiredNotifications,
  sortNotificationQueue,
} from '../notificationQueue';
import type { QueuedNotification } from '../notificationQueue';
import type { NotificationData } from '../../types';

const im = (body: string): NotificationData => ({ body, title: '微信', type: 'im-message', icon: 'svg/wechat.svg' });

describe('notificationQueue 纯函数', () => {
  it('优先级表：CLI 检测最高，播放源切换最低，未标注类型按默认', () => {
    expect(getNotificationPriority({ title: '', body: '', type: 'cli-session-detected' }))
      .toBeGreaterThan(getNotificationPriority({ title: '', body: '', type: 'update-ready' }));
    expect(getNotificationPriority({ title: '', body: '', type: 'source-switch' }))
      .toBeLessThan(getNotificationPriority({ title: '', body: '', type: 'update-downloading' }));
    expect(getNotificationPriority({ title: '', body: '' })).toBe(getNotificationPriority({ title: '', body: '', type: 'default' }));
  });

  it('同源标识依次取 Agent 名 / CLI 提供方 / 播放源 / 图标', () => {
    expect(notificationIdentityKey({ title: '', body: '', type: 'external-agent-active', agentName: 'A' })).toBe('external-agent-active|A');
    expect(notificationIdentityKey({ title: '', body: '', type: 'cli-session-detected', cliProvider: 'codex' })).toBe('cli-session-detected|codex');
    expect(notificationIdentityKey({ title: '', body: '', type: 'source-switch', sourceAppId: 'app' })).toBe('source-switch|app');
    expect(notificationIdentityKey({ title: '', body: '', type: 'im-message', icon: 'svg/qq.svg' })).toBe('im-message|svg/qq.svg');
  });

  it('合并：完全相同内容保留计数，不同内容计数加一（首条计 1）', () => {
    const first = im('你好');
    expect(mergeNotificationData(first, im('你好')).mergedCount).toBeUndefined();
    expect(mergeNotificationData(first, im('在吗')).mergedCount).toBe(2);
    expect(mergeNotificationData({ ...im('你好'), mergedCount: 3 }, im('你好')).mergedCount).toBe(3);
    expect(mergeNotificationData({ ...im('你好'), mergedCount: 3 }, im('在吗')).mergedCount).toBe(4);
  });

  it('排序：优先级降序，同优先级先入队优先', () => {
    const queue: QueuedNotification[] = [
      { data: im('晚到'), enqueuedAt: 300 },
      { data: { title: '', body: '', type: 'update-ready' }, enqueuedAt: 200 },
      { data: im('早到'), enqueuedAt: 100 },
    ];
    expect(sortNotificationQueue(queue).map((item) => item.data.body || item.data.type)).toEqual(['update-ready', '早到', '晚到']);
    expect(queue[0].data.body).toBe('晚到');
  });

  it('过期清理：超过存活时长的条目被移除', () => {
    const queue: QueuedNotification[] = [
      { data: im('旧'), enqueuedAt: 0 },
      { data: im('新'), enqueuedAt: NOTIFICATION_QUEUE_TTL_MS },
    ];
    const alive = purgeExpiredNotifications(queue, NOTIFICATION_QUEUE_TTL_MS + 1);
    expect(alive.map((item) => item.data.body)).toEqual(['新']);
  });

  it('入队：异源追加，同源就地合并替换并刷新入队时间', () => {
    let queue = enqueueNotification([], im('第一条'), 100);
    queue = enqueueNotification(queue, { title: 'QQ', body: '第二条', type: 'im-message', icon: 'svg/qq.svg' }, 200);
    expect(queue).toHaveLength(2);
    queue = enqueueNotification(queue, im('第三条'), 300);
    expect(queue).toHaveLength(2);
    const merged = queue.find((item) => item.data.icon === 'svg/wechat.svg');
    expect(merged?.data.body).toBe('第三条');
    expect(merged?.data.mergedCount).toBe(2);
    expect(merged?.enqueuedAt).toBe(300);
  });

  it('入队：先清理过期条目再追加', () => {
    const queue = enqueueNotification([{ data: im('过期'), enqueuedAt: 0 }], im('新鲜'), NOTIFICATION_QUEUE_TTL_MS + 10);
    expect(queue).toHaveLength(1);
    expect(queue[0].data.body).toBe('新鲜');
  });

  it('容量上限：超限时丢弃优先级最低且最旧的条目', () => {
    let queue: QueuedNotification[] = [];
    for (let index = 0; index < MAX_NOTIFICATION_QUEUE; index += 1) {
      queue = enqueueNotification(queue, { title: `低${index}`, body: '', type: 'source-switch', sourceAppId: `app${index}` }, index);
    }
    queue = enqueueNotification(queue, { title: '高', body: '', type: 'update-ready' }, 100);
    expect(queue).toHaveLength(MAX_NOTIFICATION_QUEUE);
    expect(queue.some((item) => item.data.title === '低0')).toBe(false);
    expect(queue.some((item) => item.data.title === '高')).toBe(true);
  });
});
