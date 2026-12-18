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
 * @file useSettingsVideo.ts
 * @description 视频播放器白名单状态与操作
 * @author 鸡哥
 */

import { useState } from 'react';
import type { VideoDetectSourceInfo } from '../../../../../../../tauri/types';
import type { useTranslation } from 'react-i18next';

interface SettingsVideoOptions {
  t: ReturnType<typeof useTranslation>['t'];
}

/**
 * 白名单条目标准化：去除首尾空白与空值
 * @param list - 待处理的白名单原始条目
 * @returns 去除空白项后的白名单条目
 */
export function normalizeVideoWhitelist(list: string[]): string[] {
  return list.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

/**
 * 视频播放器白名单状态与操作。
 * @param options - 当前设置上下文
 * @returns 供设置视图组合使用的状态与操作
 */
export function useSettingsVideo(options: SettingsVideoOptions) {
  const { t } = options;

  const [whitelist, setWhitelist] = useState<string[]>([]);
  const [whitelistDraft, setWhitelistDraft] = useState<string>('');
  const [whitelistInputError, setWhitelistInputError] = useState<string>('');
  const [detecting, setDetecting] = useState(false);
  /** 视频上岛总开关 */
  const [islandEnabled, setIslandEnabled] = useState(true);
  /** null 表示尚未检测，空数组表示检测过但无结果 */
  const [detectedSources, setDetectedSources] = useState<VideoDetectSourceInfo[] | null>(null);

  const handleDetectProcesses = async (): Promise<void> => {
    if (detecting) return;
    setDetecting(true);
    setDetectedSources(null);
    try {
      const result = await window.api.videoDetectProcesses();
      setDetectedSources(result.ok ? result.sources : []);
    } catch {
      setDetectedSources([]);
    }
    setDetecting(false);
  };

  const handleAddWhitelist = (): void => {
    const nextItem = whitelistDraft.trim();
    if (!nextItem) return;

    const exists = whitelist.some((item) => item.toLowerCase() === nextItem.toLowerCase());
    if (exists) {
      setWhitelistDraft('');
      setWhitelistInputError(t('settings.video.whitelist.alreadyExists', { defaultValue: '已在白名单中' }));
      return;
    }

    const next = normalizeVideoWhitelist([...whitelist, nextItem]);
    setWhitelist(next);
    setWhitelistDraft('');
    setWhitelistInputError('');
    window.api.videoWhitelistSet(next).catch(() => { });
  };

  return {
    whitelist,
    setWhitelist,
    whitelistDraft,
    setWhitelistDraft,
    whitelistInputError,
    setWhitelistInputError,
    detecting,
    detectedSources,
    islandEnabled,
    setIslandEnabled,
    handleDetectProcesses,
    handleAddWhitelist,
  };
}
