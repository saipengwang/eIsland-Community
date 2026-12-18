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
 * @file useDynamicIslandShell.ts
 * @description 灵动岛外壳状态与交互控制 Hook。
 * @author 鸡哥
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import useIslandStore from '../../store/isLandStore';
import { getIslandMorphDuration } from '../../store/constants/islandTransition';
import { completeIslandWindowTransition, getIslandWindowTransitionId, subscribeIslandWindowTransition } from '../../utils/islandWindowTransition';
import type { IslandState, ExpandTab } from '../../store/types';

const MUSIC_OUTER_GLOW_EFFECT_STORE_KEY = 'music-outer-glow-effect-enabled';
const CLI_OUTER_GLOW_EFFECT_STORE_KEY = 'cli-outer-glow-effect-enabled';

/** CLI 光效变更事件名（设置开关时派发） */
export const CLI_OUTER_GLOW_EFFECT_CHANGED_EVENT = 'cli-outer-glow-effect-changed';

export type { IslandState };

interface UseDynamicIslandShellOptions {
  state: IslandState;
  animationSpeed: string;
  springAnimation: boolean;
  isMusicPlaying: boolean;
  coverImage: string | null;
  isPlaying: boolean;
  /** 当前活跃的 CLI provider（无活跃会话为 null），驱动 Agent 外光圈 */
  activeCliProvider: string | null;
  setHover: () => void;
  setExpanded: () => void;
  setExpandTab: (tab: ExpandTab) => void;
  setCli: () => void;
  hasActiveCliSessionRef: React.MutableRefObject<boolean>;
  idleClickExpandRef: React.MutableRefObject<boolean>;
  isHoveringRef: React.MutableRefObject<boolean>;
  /** pill 模式下强制 click-to-hover */
  forceClickToHover?: boolean;
}

interface DynamicIslandShellState {
  morphing: boolean;
  fromState: string;
  showGlow: string | null;
  handleIslandClick: () => void;
}

/**
 * 管理灵动岛壳层形变状态与点击行为。
 * @param options - 壳层交互配置。
 * @returns 壳层状态与点击处理函数。
 */
export function useDynamicIslandShell(options: UseDynamicIslandShellOptions): DynamicIslandShellState {
  const {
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
    forceClickToHover = false,
  } = options;

  const prevStateRef = useRef(state);
  const transitionId = useSyncExternalStore(subscribeIslandWindowTransition, getIslandWindowTransitionId);
  const morphingRef = useRef(false);
  const [morphing, setMorphing] = useState(false);
  const [fromState, setFromState] = useState('');
  const [glowEffectEnabled, setGlowEffectEnabled] = useState<boolean>(true);
  const [cliGlowEffectEnabled, setCliGlowEffectEnabled] = useState<boolean>(true);

  useEffect(() => {
    let cancelled = false;
    window.api.storeRead(MUSIC_OUTER_GLOW_EFFECT_STORE_KEY).then((value) => {
      if (cancelled) return;
      if (typeof value === 'boolean') setGlowEffectEnabled(value);
    }).catch(() => {});

    const handler = (e: Event): void => {
      if (cancelled) return;
      const val = (e as CustomEvent).detail;
      if (typeof val === 'boolean') setGlowEffectEnabled(val);
    };
    window.addEventListener('music-outer-glow-effect-changed', handler);

    return () => {
      cancelled = true;
      window.removeEventListener('music-outer-glow-effect-changed', handler);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    window.api.storeRead(CLI_OUTER_GLOW_EFFECT_STORE_KEY).then((value) => {
      if (cancelled) return;
      if (typeof value === 'boolean') setCliGlowEffectEnabled(value);
    }).catch(() => {});

    const handler = (e: Event): void => {
      if (cancelled) return;
      const val = (e as CustomEvent).detail;
      if (typeof val === 'boolean') setCliGlowEffectEnabled(val);
    };
    window.addEventListener(CLI_OUTER_GLOW_EFFECT_CHANGED_EVENT, handler);

    return () => {
      cancelled = true;
      window.removeEventListener(CLI_OUTER_GLOW_EFFECT_CHANGED_EVENT, handler);
    };
  }, []);

  // 目标状态与来源动画必须在同一次绘制前提交，避免先显示新尺寸再补上一帧旧动画。
  useLayoutEffect(() => {
    let completionFrame = 0;
    const completeOnNextFrame = (): void => {
      if (transitionId) {
        completionFrame = requestAnimationFrame(() => completeIslandWindowTransition(transitionId));
      }
    };
    if (prevStateRef.current !== state) {
      setFromState(prevStateRef.current);
      prevStateRef.current = state;
    } else if (!morphingRef.current) {
      completeOnNextFrame();
      return () => { if (completionFrame) cancelAnimationFrame(completionFrame); };
    }
    morphingRef.current = true;
    setMorphing(true);
    const id = setTimeout(() => {
      morphingRef.current = false;
      setMorphing(false);
      setFromState('');
      completeOnNextFrame();
    }, getIslandMorphDuration(animationSpeed, springAnimation));
    return () => {
      clearTimeout(id);
      if (completionFrame) cancelAnimationFrame(completionFrame);
    };
  }, [state, animationSpeed, springAnimation, transitionId]);

  const handleIslandClick = useCallback(() => {
    /** pill 模式下 idle/lyrics/lyricsTranslation/video/agentVoiceInput/cli 点击均进入 hover */
    const clickToHoverStates = state === 'idle' || state === 'lyrics' || state === 'lyricsTranslation' || state === 'video' || state === 'cli' || (state as string) === 'agentVoiceInput';
    if (clickToHoverStates && (forceClickToHover || idleClickExpandRef.current)) {
      isHoveringRef.current = true;
      // 点击进入与悬浮一致：歌词态直达歌曲页（expanded song），CLI 态直达控制台（maxExpand cli）。
      if (state === 'lyrics' || state === 'lyricsTranslation') {
        setExpandTab('song');
        setExpanded();
      } else if (state === 'cli') {
        const store = useIslandStore.getState();
        store.setMaxExpandTab('cli');
        store.setMaxExpand();
      } else {
        setHover();
      }
      return;
    }

    if (state === 'hover') {
      setExpanded();
      return;
    }

    if (state === 'expanded' || state === 'maxExpand' || state === 'announcement') {
      const store = useIslandStore.getState();
      const launcherVisible = store.maxExpandAppModeEnabled && store.maxExpandLauncherVisible;
      // 退出 maxExpand 时，仅当当前在 CLI 子标签且存在活跃的 Claude 会话才进入 cli 态
      if (state === 'maxExpand' && !launcherVisible && hasActiveCliSessionRef.current && store.maxExpandTab === 'cli') {
        setCli();
        return;
      }
      setHover();
    }
  }, [state, setExpanded, setExpandTab, setHover, setCli, hasActiveCliSessionRef, idleClickExpandRef, isHoveringRef, forceClickToHover]);

  const musicGlow = glowEffectEnabled && isMusicPlaying && coverImage ? (isPlaying ? 'playing' : 'paused') : null;
  // Agent 运行时的外光圈：颜色按 provider 品牌色区分（cli-<provider>），音乐播放时优先使用音乐光效
  const cliGlow = cliGlowEffectEnabled && activeCliProvider && !musicGlow ? `cli-${activeCliProvider}` : null;
  return {
    morphing,
    fromState,
    handleIslandClick,
    showGlow: musicGlow ?? cliGlow,
  };
}
