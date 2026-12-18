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
 * @file useDynamicIslandCoordinator.ts
 * @description 灵动岛主协调 Hook，整合状态、订阅与渲染数据。
 * @author 鸡哥
 */

import { useCallback } from 'react';
import useFileTransferDrop from '../states/fileTransfer/hooks/useFileTransferDrop';
import useIslandStore from '../../store/isLandStore';
import { resolveIslandTarget } from '../../store/slices/islandArbiter';
import usePageActivity from './usePageActivity';
import { useDynamicIslandShell } from './useDynamicIslandShell';
import useIslandDominantColor from './useIslandDominantColor';
import useIslandHoverInteraction from './useIslandHoverInteraction';
import useIslandNowPlayingSync from './useIslandNowPlayingSync';
import useIslandNotificationSubscriptions from './useIslandNotificationSubscriptions';
import useIslandSettingsSync from './useIslandSettingsSync';
import { useIslandStartupAnnouncements } from './useIslandStartupAnnouncements';
import useIslandTimerAndAlarm from './useIslandTimerAndAlarm';
import useIslandBreakReminder from './useIslandBreakReminder';
import useIslandBackgroundVideoSync from './useIslandBackgroundVideoSync';
import useIslandStateBridges from './useIslandStateBridges';
import useTraeIslandBridge from './useTraeIslandBridge';
import useIslandBackgroundMediaController from './useIslandBackgroundMediaController';
import { useIslandEscapeNavigation } from './useIslandEscapeNavigation';
import { resolveHoverLeaveTarget } from './hoverLeaveTarget';
import useIslandShellPresentation from './useIslandShellPresentation';
import useIslandRuntimeRefs from './useIslandRuntimeRefs';
import useIslandDrag from './useIslandDrag';
import { useIslandAutoDim } from './useIslandAutoDim';
import { useIslandOutlineContrast } from './useIslandOutlineContrast';
import useClaudeCliSessionStatus from './useClaudeCliSessionStatus';
import type selectDynamicIslandState from '../utils/selectDynamicIslandState';

interface UseDynamicIslandCoordinatorOptions {
  store: ReturnType<typeof selectDynamicIslandState>;
  t: (key: string, options?: Record<string, unknown>) => string;
  language: string | undefined;
}

interface DynamicIslandCoordinatorState {
  shellClassName: string;
  shellStyle: React.CSSProperties | undefined;
  handleIslandClick: () => void;
  handleIslandMouseEnter: () => void;
  bgMedia: { type: 'image' | 'video'; previewUrl: string } | null;
  bgVideoElementRef: React.MutableRefObject<HTMLVideoElement | null>;
  bgVideoHwDecode: boolean;
  bgVideoMuted: boolean;
  bgVideoVolume: number;
  bgVideoFit: 'cover' | 'contain';
  handleVideoLoadedMetadata: (event: React.SyntheticEvent<HTMLVideoElement>) => void;
  handleVideoCanPlay: (event: React.SyntheticEvent<HTMLVideoElement>) => void;
}

/**
 * 协调灵动岛运行时逻辑并返回渲染所需状态。
 * @param options - 协调器初始化参数。
 * @returns 灵动岛渲染所需的聚合状态。
 */
export default function useDynamicIslandCoordinator(options: UseDynamicIslandCoordinatorOptions): DynamicIslandCoordinatorState {
  usePageActivity();
  const { store, t, language } = options;
  const {
    state,
    setHover,
    setIdle,
    setExpanded,
    setCli,
    setVideo,
    setLyrics,
    setLyricsTranslation,
    setExpandTab,
    setAnnouncement,
    setAgentVoiceInput,
    setFileTransfer,
    timerData,
    setTimerData,
    setNotification,
    handleNowPlayingUpdate,
    updateProgress,
    coverImage,
    isMusicPlaying,
    isPlaying,
    dominantColor,
    setDominantColor,
    setSyncedLyrics,
    setTranslationLyrics,
    setLyricsLoading,
    syncedLyrics,
    lyricsLoading,
    translationLyrics,
    springAnimation,
    animationSpeed,
    shapeMode,
  } = store;

  const {
    initRef,
    isHoveringRef,
    enterTimerRef,
    leaveTimerRef,
    setNotificationRef,
    expandLeaveIdleRef,
    maxExpandLeaveIdleRef,
    idleClickExpandRef,
    pendingAnnouncementAfterGuideRef,
    pendingAnnouncementAppVersionRef,
    startupAutoCheckHandledRef,
    autoDimEnabledRef,
    autoDimDelayRef,
    outlineModeRef,
    positionLockedRef,
  } = useIslandRuntimeRefs({
    setNotification,
  });

  const { hasActiveSessionRef: hasActiveCliSessionRef, activeCliProvider } = useClaudeCliSessionStatus();

  const {
    bgOpacityRef,
    bgBlurRef,
    bgVideoFit,
    bgVideoMuted,
    bgVideoLoop,
    bgVideoVolume,
    bgVideoRate,
    bgVideoHwDecode,
    bgVideoElementRef,
    bgMedia,
    setBgVideoFit,
    setBgVideoMuted,
    setBgVideoLoop,
    setBgVideoVolume,
    setBgVideoRate,
    setBgVideoHwDecode,
    applyBgMedia,
    handleVideoLoadedMetadata,
    handleVideoCanPlay,
  } = useIslandBackgroundMediaController();

  const {
    morphing,
    fromState,
    showGlow,
    handleIslandClick,
  } = useDynamicIslandShell({
    state,
    animationSpeed,
    springAnimation,
    isMusicPlaying,
    coverImage,
    isPlaying,
    activeCliProvider,
    setHover,
    setExpanded,
    setExpandTab,
    setCli,
    hasActiveCliSessionRef,
    idleClickExpandRef,
    isHoveringRef,
    forceClickToHover: shapeMode === 'pill',
  });

  useIslandNowPlayingSync({
    handleNowPlayingUpdate,
    updateProgress,
    setSyncedLyrics,
    setTranslationLyrics,
    setLyricsLoading,
    progressEnabled: state === 'lyrics' || state === 'lyricsTranslation' || state === 'cli'
      || (state === 'hover' && store.hoverTab === 'lyrics')
      || (state === 'expanded' && (store.expandTab === 'song' || store.expandTab === 'overview'))
      || store.maxExpandSongActive,
  });

  useIslandDominantColor({
    coverImage,
    setDominantColor,
  });

  useIslandTimerAndAlarm({
    language,
    timerData,
    setTimerData,
    setNotificationRef,
    t,
  });

  useIslandBreakReminder({
    language,
    setNotificationRef,
    t,
  });

  useIslandSettingsSync({
    language,
    initRef,
    setNotificationRef,
    applyBgMedia,
    expandLeaveIdleRef,
    maxExpandLeaveIdleRef,
    idleClickExpandRef,
    bgOpacityRef,
    bgBlurRef,
    setBgVideoFit,
    setBgVideoMuted,
    setBgVideoLoop,
    setBgVideoVolume,
    setBgVideoRate,
    setBgVideoHwDecode,
    autoDimEnabledRef,
    autoDimDelayRef,
    outlineModeRef,
    positionLockedRef,
  });

  useIslandAutoDim({
    autoDimEnabledRef,
    autoDimDelayRef,
  });

  useIslandOutlineContrast({
    outlineModeRef,
  });

  useIslandStateBridges({
    state,
    isPlaying,
    syncedLyrics,
    lyricsLoading,
    translationLyrics,
    setLyrics,
    setLyricsTranslation,
    setAgentVoiceInput,
    setIdle,
    timerState: timerData?.state ?? 'idle',
  });

  // Trae 会话上岛由 CLI 状态 Hook 统一仲裁；桥仅记录用户主动关闭 Trae 卡的抑制标记。
  useTraeIslandBridge(state);

  useIslandEscapeNavigation({
    state,
    setIdle,
    setHover,
    setExpanded,
    setLyrics,
    setLyricsTranslation,
    setCli,
    setVideo,
    // Escape 返回与鼠标移出共用判定：按统一仲裁胜者回落到对应活动页。
    resolveLeaveTarget: () => resolveHoverLeaveTarget(useIslandStore.getState()),
  });

  useIslandStartupAnnouncements({
    language,
    state,
    setAnnouncement,
    startupAutoCheckHandledRef,
    pendingAnnouncementAfterGuideRef,
    pendingAnnouncementAppVersionRef,
    setNotificationRef,
    t,
  });

  useIslandBackgroundVideoSync({
    bgMedia,
    bgVideoElementRef,
    bgVideoVolume,
    bgVideoRate,
    bgVideoLoop,
    bgVideoHwDecode,
  });

  useIslandNotificationSubscriptions({
    language,
    t,
    setNotificationRef,
  });

  const handleIslandMouseEnter = useIslandHoverInteraction({
    state,
    setHover,
    setExpanded,
    setExpandTab,
    setIdle,
    setLyrics,
    setLyricsTranslation,
    setCli,
    setVideo,
    isHoveringRef,
    idleClickExpandRef,
    expandLeaveIdleRef,
    maxExpandLeaveIdleRef,
    enterTimerRef,
    leaveTimerRef,
    forceClickToHover: shapeMode === 'pill',
  });

  useFileTransferDrop({ state, setFileTransfer });

  const {
    shellClassName,
    shellStyle,
  } = useIslandShellPresentation({
    state,
    morphing,
    fromState,
    showGlow,
    springAnimation,
    animationSpeed,
    shapeMode,
    dominantColor,
  });

  // 多活动共存时横扫在可见活动间循环切换：主活动恒为 ordered[0]，向右取下一个、向左取末尾。
  const handleIslandSwipe = useCallback((direction: 1 | -1) => {
    const current = useIslandStore.getState();
    const { ordered } = resolveIslandTarget(current.islandActivities, current.islandPrimaryOverrideId);
    if (ordered.length < 2) return;
    current.promoteIslandActivity(ordered[(direction + ordered.length) % ordered.length].id);
  }, []);

  const { wrapClick } = useIslandDrag({
    shapeMode,
    state,
    positionLockedRef,
    detachedCount: store.detachedIslandActivities.length,
    onSwipe: handleIslandSwipe,
  });

  return {
    shellClassName,
    shellStyle,
    handleIslandMouseEnter,
    bgMedia,
    bgVideoElementRef,
    bgVideoHwDecode,
    bgVideoMuted,
    bgVideoVolume,
    bgVideoFit,
    handleVideoLoadedMetadata,
    handleVideoCanPlay,
    handleIslandClick: wrapClick(handleIslandClick),
  };
}
