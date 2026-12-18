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
 * @file alarmUtils.ts
 * @description 闹钟模块工具函数：持久化、数据规范化、格式化。
 * @author 鸡哥
 */

import { normalizeSystemAlarmRingtone } from '../../../../../../utils/audio/alarmSound';
import { STORE_KEY } from '../types/alarmTypes';
import type { AlarmItem } from '../types/alarmTypes';

/**
 * 通过 IPC 将闹钟列表异步写入本地存储
 * @param items - 需要持久化的闹钟列表
 */
export function persistAlarms(items: AlarmItem[]): void {
  window.api.storeWrite(STORE_KEY, items).catch(() => {});
}

/**
 * 规范化旧版本存储的闹钟数据，补齐缺失字段并修正非法值
 * @param items - 从本地存储读取的原始闹钟列表
 * @returns 字段完整、格式统一的闹钟列表
 */
export function normalizeAlarms(items: AlarmItem[]): AlarmItem[] {
  return items.map((a) => ({
    ...a,
    hour: a.hour ?? 0,
    minute: a.minute ?? 0,
    second: a.second ?? 0,
    label: a.label ?? '',
    enabled: a.enabled ?? true,
    repeat: Array.isArray(a.repeat) ? a.repeat : [],
    ringtone: normalizeSystemAlarmRingtone(a.ringtone),
    loop: typeof a.loop === 'boolean' ? a.loop : true,
    createdAt: a.createdAt ?? Date.now(),
  }));
}

/**
 * 将时分秒格式化为 HH:MM:SS 字符串
 * @param h - 小时
 * @param m - 分钟
 * @param s - 秒
 * @returns 两位补零的时间字符串
 */
export function formatTime(h: number, m: number, s: number): string {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 切换某个星期几在重复列表中的选中状态
 * @param list - 当前已选中的星期几列表
 * @param day - 需要切换的星期几
 * @returns 切换后的新星期几列表，不修改原数组
 */
export function toggleWeekday(list: import('../types/alarmTypes').Weekday[], day: import('../types/alarmTypes').Weekday): import('../types/alarmTypes').Weekday[] {
  return list.includes(day) ? list.filter((d) => d !== day) : [...list, day];
}
