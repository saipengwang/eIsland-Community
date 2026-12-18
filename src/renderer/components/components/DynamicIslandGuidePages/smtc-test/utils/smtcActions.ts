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
 * @file smtcActions.ts
 * @description 引导 SMTC — SMTC 订阅与数据处理
 * @author 鸡哥
 */

import { extractDominantColor } from '../utils/smtcUtils';
import { runtime, dominantColorCache, notify } from './smtcStore';
import type { NowPlayingInfo } from '../../../../../../tauri/types/media';
import type { SmtcMediaMeta } from '../types';

let requestVersion = 0;

/**
 * 构建当前播放信息的 meta 快照
 * @param info - SMTC 推送的当前播放信息
 * @param coverImage - 封面图 URL，无封面时为 null
 * @param dominantColor - 从封面提取的主色 RGB 三元组
 * @param sourceAppId - 播放来源应用的标识
 * @returns 可直接渲染的媒体元数据快照
 */
function buildMeta(
  info: NowPlayingInfo,
  coverImage: string | null,
  dominantColor: [number, number, number],
  sourceAppId: string,
): SmtcMediaMeta {
  return {
    coverImage,
    dominantColor,
    sourceAppId,
    title: info.title,
    artist: info.artist,
    album: info.album ?? '',
    isPlaying: info.isPlaying,
  };
}

/**
 * 处理封面更新并解析封面主色
 * @param thumbnail - 本次推送携带的封面图 URL，可能为空
 * @param hasThumbnail - 本次推送是否携带了新的封面字段
 * @returns 封面主色 RGB 三元组；无封面或解析失败时为 [0, 0, 0]
 */
async function resolveCover(thumbnail: string | null | undefined, hasThumbnail: boolean): Promise<[number, number, number]> {
  const newCover = hasThumbnail ? thumbnail ?? null : runtime.coverImage;
  runtime.coverImage = newCover;

  if (newCover) {
    const cached = dominantColorCache.get(newCover);
    if (cached) return cached;
    dominantColorCache.clear();
    const pending = extractDominantColor(newCover);
    dominantColorCache.set(newCover, pending);
    return pending;
  }
  dominantColorCache.clear();
  return [0, 0, 0];
}

/**
 * 获取播放源应用标识（仅查询一次，之后复用缓存值）
 * @returns 播放来源应用标识，查询失败或无来源时为空字符串
 */
async function resolveSourceAppId(): Promise<string> {
  if (runtime.sourceAppId) return runtime.sourceAppId;
  try {
    const result = await window.api.musicDetectSourceAppId();
    const sources = result?.sources ?? [];
    const active = sources.find((s) => s.isPlaying && s.hasTitle) ?? sources[0];
    if (active) return active.sourceAppId;
  } catch { /* ignore */ }
  return '';
}

/**
 * 处理 SMTC 当前播放推送，更新运行时状态并通知订阅方
 * @param info - 当前播放信息，为 null 或无标题时视为无媒体播放
 */
export async function handleNowPlaying(info: NowPlayingInfo | null): Promise<void> {
  if (!runtime.initialized) return;
  const version = ++requestVersion;
  if (!info || !info.title) {
    runtime.status = 'no-media';
    runtime.meta = null;
    runtime.coverImage = null;
    runtime.dominantColor = [0, 0, 0];
    dominantColorCache.clear();
    notify();
    return;
  }

  const hasThumbnail = Object.prototype.hasOwnProperty.call(info, 'thumbnail');
  const color = await resolveCover(info.thumbnail, hasThumbnail);
  if (!runtime.initialized || requestVersion !== version) return;
  const sourceAppId = await resolveSourceAppId();
  if (!runtime.initialized || requestVersion !== version) return;
  runtime.dominantColor = color;
  runtime.sourceAppId = sourceAppId;

  runtime.meta = buildMeta(info, runtime.coverImage, runtime.dominantColor, runtime.sourceAppId);
  runtime.status = 'success';
  notify();
}

/** 初始化 SMTC 订阅（仅执行一次） */
export function ensureInitialized(): void {
  if (runtime.initialized) return;
  runtime.initialized = true;

  const version = ++requestVersion;
  window.api.mediaCurrentInfoGet().then((info) => {
    if (!runtime.initialized || requestVersion !== version) return;
    return handleNowPlaying(info);
  }).catch(() => {});
  runtime.unsubscribe = window.api.onNowPlayingInfo(handleNowPlaying);
}

/** 释放 SMTC 订阅与状态，允许下次 ensureInitialized 重新创建 */
export function dispose(): void {
  if (!runtime.initialized) return;
  requestVersion += 1;
  runtime.initialized = false;
  runtime.unsubscribe?.();
  runtime.unsubscribe = null;
  runtime.status = 'loading';
  runtime.meta = null;
  runtime.coverImage = null;
  runtime.dominantColor = [0, 0, 0];
  runtime.sourceAppId = '';
  dominantColorCache.clear();
}
