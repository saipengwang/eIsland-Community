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
 * @file islandDetachedBadges.tsx
 * @description minimal 多活动共存的分离角标：贴合岛体之外的活动以圆形角标显示在两侧，点按切换、长按展开。
 * @author 鸡哥
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import useIslandStore from '../../store/isLandStore';
import { AgentIcon } from '../../utils/SvgIcon';
import { ISLAND_RELEVANCE } from '../../store/slices/islandArbiter';
import type { IslandActivity } from '../../store/slices/islandArbiter';
import type { IslandShapeMode, IslandState } from '../../store/types';
import type { JSX } from 'react';

/** 角标直径（px），与 geometry.rs 的 DETACHED_SLOT_WIDTH=44（34+10 间距）对应 */
const BADGE_SIZE = 34;
/** 角标与岛体边缘的间距（px） */
const BADGE_GAP = 10;
/** 长按展开阈值（ms） */
const LONG_PRESS_MS = 500;
/** 角标离场动画时长（ms），与 detached-badge-out 关键帧保持一致 */
const BADGE_EXIT_MS = 220;

/**
 * 紧凑仲裁态下岛体的逻辑尺寸（宽×高），与 shell.css 各状态规则保持一致；
 * 未列出的状态（hover/expanded 等交互页）不渲染角标。
 */
const COMPACT_SHELL_SIZES: Record<IslandShapeMode, Partial<Record<IslandState, [number, number]>>> = {
  notch: {
    idle: [260, 42],
    cli: [500, 42],
    video: [260, 42],
    lyrics: [500, 42],
    lyricsTranslation: [500, 60],
    notification: [500, 88],
  },
  pill: {
    idle: [260, 42],
    cli: [420, 42],
    video: [260, 42],
    lyrics: [420, 42],
    /* 原生窗口在 pill 下未收窄歌词翻译态（geometry.rs 仅覆盖 expand-lyrics），仍为 500×60 */
    lyricsTranslation: [500, 60],
    notification: [420, 44],
  },
};

/** CLI 角标使用提供方品牌图标 */
const CLI_BADGE_ICONS = {
  claude: AgentIcon.CLAUDE,
  codex: AgentIcon.CODEX,
  trae: AgentIcon.TRAE,
  dsh: AgentIcon.DEEPSEEK,
  qoder: AgentIcon.QODER,
} as const;

/**
 * 渲染角标中心图标：CLI 用品牌图标（claude/qoder 自带底色保留原色，其余单色随主题），视频用来源图标，音乐用封面。
 * @param activity - 角标对应的活动。
 * @param videoIcon - 当前视频来源图标 dataUrl。
 * @param coverImage - 当前音乐封面地址。
 * @param isPlaying - 音乐是否播放中，用于控制角标封面旋转。
 * @returns 图标元素或占位符号。
 */
function renderBadgeIcon(activity: IslandActivity, videoIcon: string | null, coverImage: string | null, isPlaying: boolean): JSX.Element {
  if (activity.kind === 'cli') {
    const provider = activity.provider ?? 'claude';
    // claude 与 qoder 的图标自带底色，单色滤镜会把整张图洗成纯白方块，需保留原色
    const colored = provider === 'claude' || provider === 'qoder';
    return (
      <img className={`island-detached-badge-icon${colored ? ' no-filter' : ''}`}
        src={CLI_BADGE_ICONS[provider]}
        alt=""
        draggable={false}
      />
    );
  }
  if (activity.kind === 'video') {
    return videoIcon
      ? <img className="island-detached-badge-icon no-filter" src={videoIcon} alt="" draggable={false} />
      : <span className="island-detached-badge-fallback">▶</span>;
  }
  return coverImage
    ? <img className={`island-detached-badge-icon no-filter cover${isPlaying ? '' : ' paused'}`} src={coverImage} alt="" draggable={false} />
    : <span className="island-detached-badge-fallback">♪</span>;
}

/** 离场角标：记录被切换下来的活动及其原槽位，用于播放退出动画 */
interface LeavingBadge {
  activity: IslandActivity;
  index: number;
}

/**
 * 分离角标组：第一个角标贴岛体右侧，第二个贴左侧，垂直居中对齐岛体。
 * @returns 角标按钮片段；无分离活动或处于交互页时返回 null。
 */
export default function IslandDetachedBadges(): JSX.Element | null {
  const { t } = useTranslation();
  const {
    detached,
    state,
    shapeMode,
    videoInfo,
    coverImage,
    isPlaying,
    promoteIslandActivity,
    setExpanded,
  } = useIslandStore(useShallow((store) => ({
    detached: store.detachedIslandActivities,
    state: store.state,
    shapeMode: store.shapeMode,
    videoInfo: store.videoInfo,
    coverImage: store.coverImage,
    isPlaying: store.isPlaying,
    promoteIslandActivity: store.promoteIslandActivity,
    setExpanded: store.setExpanded,
  })));
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);
  const [leaving, setLeaving] = useState<LeavingBadge[]>([]);
  const previousDetachedRef = useRef<IslandActivity[]>([]);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 角标被切换下来时保留一小段时间播放离场动画，直接移除会让主岛与角标互换显得突兀。
  useEffect(() => {
    const previous = previousDetachedRef.current;
    previousDetachedRef.current = detached;
    const activeIds = new Set(detached.map((activity) => activity.id));
    const removed = previous
      .map((activity, index) => ({ activity, index }))
      .filter((item) => !activeIds.has(item.activity.id));
    if (removed.length === 0) return undefined;
    if (exitTimerRef.current !== null) clearTimeout(exitTimerRef.current);
    setLeaving(removed);
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      setLeaving([]);
    }, BADGE_EXIT_MS);
    return undefined;
  }, [detached]);

  // 卸载时清理离场计时器，避免组件已销毁仍触发状态更新。
  useEffect(() => () => {
    if (exitTimerRef.current !== null) clearTimeout(exitTimerRef.current);
  }, []);

  const clearLongPress = useCallback((): void => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const handlePointerDown = useCallback((id: string): void => {
    longPressFiredRef.current = false;
    clearLongPress();
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      longPressFiredRef.current = true;
      promoteIslandActivity(id);
      setExpanded();
    }, LONG_PRESS_MS);
  }, [clearLongPress, promoteIslandActivity, setExpanded]);

  const handleClick = useCallback((id: string): void => {
    clearLongPress();
    // 长按已触发切换+展开时，抑制随之而来的 click，避免重复仲裁。
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    promoteIslandActivity(id);
  }, [clearLongPress, promoteIslandActivity]);

  // 分离角标最多 2 个，用固定数量的 useCallback 生成无参处理器，
  // 再按索引以成员表达式传入 JSX，规避 jsx-no-bind 与 hooks 循环限制。
  const firstId = detached[0]?.id;
  const secondId = detached[1]?.id;
  const onClickFirst = useCallback((): void => { if (firstId !== undefined) handleClick(firstId); }, [firstId, handleClick]);
  const onClickSecond = useCallback((): void => { if (secondId !== undefined) handleClick(secondId); }, [secondId, handleClick]);
  const onDownFirst = useCallback((): void => { if (firstId !== undefined) handlePointerDown(firstId); }, [firstId, handlePointerDown]);
  const onDownSecond = useCallback((): void => { if (secondId !== undefined) handlePointerDown(secondId); }, [secondId, handlePointerDown]);
  const clickHandlers = [onClickFirst, onClickSecond];
  const downHandlers = [onDownFirst, onDownSecond];

  const size = COMPACT_SHELL_SIZES[shapeMode][state];
  if (!size || (detached.length === 0 && leaving.length === 0)) return null;

  const [width, height] = size;
  const edgeOffset = width / 2 + BADGE_GAP;
  const top = height / 2 - BADGE_SIZE / 2;
  // 离场角标排在前、活跃角标排在后，保证新角标绘制在退场动画之上。
  const badges = [
    ...leaving.map((item) => ({ ...item, isLeaving: true })),
    ...detached.map((activity, index) => ({ activity, index, isLeaving: false })),
  ];

  return (
    <>
      {badges.map(({ activity, index, isLeaving }) => {
        const label = t('island.detached.switchTo', { name: t(`island.detached.kind.${activity.kind}`) });
        // 统一用 left 定位：两个角标互换槽位时 left 可过渡，避免瞬移。
        const horizontal = index === 0
          ? { left: `calc(50% + ${edgeOffset}px)` }
          : { left: `calc(50% - ${edgeOffset + BADGE_SIZE}px)` };
        return (
          <button key={`${activity.id}:${isLeaving ? 'out' : 'in'}`}
            type="button"
            className={isLeaving ? 'island-detached-badge leaving' : 'island-detached-badge'}
            style={{ ...horizontal, top: `${top}px` }}
            aria-label={label}
            title={label}
            onClick={isLeaving ? undefined : clickHandlers[index]}
            onPointerDown={isLeaving ? undefined : downHandlers[index]}
            onPointerUp={isLeaving ? undefined : clearLongPress}
            onPointerLeave={isLeaving ? undefined : clearLongPress}
          >
            {renderBadgeIcon(activity, videoInfo?.iconDataUrl ?? null, coverImage, isPlaying)}
            {!isLeaving && activity.relevanceScore >= ISLAND_RELEVANCE.cliWaitingPermission && (
              <span className="island-detached-badge-alert" aria-hidden="true" />
            )}
          </button>
        );
      })}
    </>
  );
}
