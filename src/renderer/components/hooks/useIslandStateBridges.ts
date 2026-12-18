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
 * @file useIslandStateBridges.ts
 * @description 灵动岛状态桥接逻辑 Hook。
 * @author 鸡哥
 */

import { useEffect, useRef, useState } from 'react';
import { subscribeLyricsEnabled, useLyricsDisplayStore } from '../../store/lyricsDisplayStore';
import useIslandStore from '../../store/isLandStore';
import { ISLAND_RELEVANCE } from '../../store/slices/islandArbiter';
import isCurrentLyricIdenticalToTranslation from '../states/lyrics/utils/isCurrentLyricIdenticalToTranslation';
import type { SyncedLyricLine, TimerState } from '../../store/types';
import type { TranslationLyricsResult } from '../../api/lyrics/lrcApi';
import type { IslandState } from './useDynamicIslandShell';

/** 视频暂停宽限期：暂停后保留在岛上 1 分钟，未恢复播放才下岛 */
const VIDEO_PAUSE_RETRACT_MS = 60_000;

interface UseIslandStateBridgesOptions {
  state: IslandState;
  timerState: TimerState;
  isPlaying: boolean;
  syncedLyrics: SyncedLyricLine[] | null;
  lyricsLoading: boolean;
  translationLyrics: TranslationLyricsResult | null;
  setLyrics: () => void;
  setLyricsTranslation: () => void;
  setAgentVoiceInput: () => void;
  setIdle: (force?: boolean) => void;
}

/**
 * 处理语音输入状态与歌词状态桥接。
 * @param options - 状态桥接配置。
 */
export default function useIslandStateBridges(options: UseIslandStateBridgesOptions): void {
  const {
    state,
    timerState,
    isPlaying,
    syncedLyrics,
    lyricsLoading,
    translationLyrics,
    setLyrics,
    setLyricsTranslation,
    setAgentVoiceInput,
    setIdle,
  } = options;

  // 桥接只关心是否需要切换歌词页面，不应让每个进度 tick 重渲染整岛。
  const isCurrentTranslationIdentical = useIslandStore((store) => (
    (store.state === 'idle' || store.state === 'lyrics')
      && isCurrentLyricIdenticalToTranslation(store.syncedLyrics, store.translationLyrics, store.currentPositionMs)
  ));

  // 歌词功能关闭时不显示歌词，改为显示「歌名 - 歌手」。
  const songTitleMode = useLyricsDisplayStore((store) => store.lyricsEnabled === false);
  const hasSongTitle = useIslandStore((store) => Boolean(store.mediaInfo.title));
  const uiStateLocked = useIslandStore((store) => store.uiStateLocked);
  useEffect(() => subscribeLyricsEnabled(), []);

  /** 音乐/视频上岛总开关，关闭后对应内容不接管岛 */
  const [musicIslandEnabled, setMusicIslandEnabled] = useState(true);
  const [videoIslandEnabled, setVideoIslandEnabled] = useState(true);

  /** 视频上岛：视频源存在即提交候选（评分高于音乐）；暂停保留 1 分钟宽限期，源消失或超时才下岛 */
  const videoInfo = useIslandStore((store) => store.videoInfo);
  const videoPauseStartRef = useRef<number | null>(null);
  useEffect(() => {
    if (uiStateLocked) return;
    const store = useIslandStore.getState();
    if (!videoInfo || !videoIslandEnabled || timerState !== 'idle') {
      videoPauseStartRef.current = null;
      store.retractIslandActivity('video');
      return;
    }
    if (videoInfo.isPlaying) {
      videoPauseStartRef.current = null;
      store.submitIslandActivity({ id: 'video', kind: 'video', relevanceScore: ISLAND_RELEVANCE.video });
      return;
    }
    // 暂停：记录暂停起点（effect 重跑不重置），宽限期内保留候选，到期下岛。
    if (videoPauseStartRef.current === null) videoPauseStartRef.current = Date.now();
    const remaining = VIDEO_PAUSE_RETRACT_MS - (Date.now() - videoPauseStartRef.current);
    if (remaining <= 0) {
      store.retractIslandActivity('video');
      return;
    }
    store.submitIslandActivity({ id: 'video', kind: 'video', relevanceScore: ISLAND_RELEVANCE.video });
    const timer = setTimeout(() => {
      useIslandStore.getState().retractIslandActivity('video');
    }, remaining);
    return () => clearTimeout(timer);
  }, [uiStateLocked, timerState, videoInfo, videoIslandEnabled]);

  const [lyricsTranslationEnabled, setLyricsTranslationEnabled] = useState<boolean>(true);
  useEffect(() => {
    window.api.musicLyricsTranslationEnabledGet().then(setLyricsTranslationEnabled).catch(() => {});
    window.api.musicIslandEnabledGet?.().then(setMusicIslandEnabled).catch(() => {});
    window.api.videoIslandEnabledGet?.().then(setVideoIslandEnabled).catch(() => {});
    const unsub = window.api.onSettingsChanged((channel, value) => {
      if (channel === 'music:lyrics-translation-enabled') setLyricsTranslationEnabled(value as boolean);
      if (channel === 'music:island-enabled') setMusicIslandEnabled(value as boolean);
      if (channel === 'video:island-enabled') setVideoIslandEnabled(value as boolean);
    });
    const onLocal = (e: Event) => {
      const { channel, value } = (e as CustomEvent).detail;
      if (channel === 'music:lyrics-translation-enabled') setLyricsTranslationEnabled(value);
      if (channel === 'music:island-enabled') setMusicIslandEnabled(value);
      if (channel === 'video:island-enabled') setVideoIslandEnabled(value);
    };
    window.addEventListener('island:setting-changed', onLocal);
    return () => { unsub(); window.removeEventListener('island:setting-changed', onLocal); };
  }, []);

  useEffect(() => {
    const unsub = window.api?.onAgentVoiceInputState?.((active: boolean) => {
      const currentState = state;
      if (active) {
        if (currentState === 'expanded' || currentState === 'maxExpand') return;
        setAgentVoiceInput();
      } else {
        if (currentState === 'agentVoiceInput') {
          setIdle(true);
        }
      }
    });
    return () => { unsub?.(); };
  }, [state, setAgentVoiceInput, setIdle]);

  useEffect(() => {
    // 音乐上岛：满足播放条件即提交候选，是否上岛/让位由统一仲裁决定；翻译升级由下方 effect 接管。
    const store = useIslandStore.getState();
    const hasLyricLine = !songTitleMode && ((syncedLyrics?.length ?? 0) > 0 || lyricsLoading);
    const canShow = musicIslandEnabled && timerState === 'idle' && isPlaying && (hasLyricLine || hasSongTitle);
    if (canShow) {
      store.submitIslandActivity({ id: 'music', kind: 'music', relevanceScore: ISLAND_RELEVANCE.music });
    } else {
      store.retractIslandActivity('music');
    }
  }, [timerState, isPlaying, syncedLyrics, lyricsLoading, musicIslandEnabled, songTitleMode, hasSongTitle]);

  /** 歌词状态下翻译歌词加载完成 → 升级到 lyricsTranslation（原文与翻译一致时保持 lyrics） */
  useEffect(() => {
    if (state !== 'lyrics') return;
    if (!lyricsTranslationEnabled || songTitleMode) return;
    const hasTranslation = translationLyrics?.status === 'available'
      && Boolean(translationLyrics.lines && translationLyrics.lines.length > 0);
    if (hasTranslation) {
      if (isCurrentTranslationIdentical) return;
      setLyricsTranslation();
    }
  }, [state, translationLyrics, lyricsTranslationEnabled, isCurrentTranslationIdentical, songTitleMode, setLyricsTranslation]);

  /** 翻译歌词关闭或只显示歌名时，从 lyricsTranslation 回退到 lyrics；UI 锁定期间无法切换，解锁后重试 */
  useEffect(() => {
    if (uiStateLocked) return;
    if (state === 'lyricsTranslation' && (!lyricsTranslationEnabled || songTitleMode)) {
      setLyrics();
    }
  }, [state, lyricsTranslationEnabled, songTitleMode, uiStateLocked, setLyrics]);
}
