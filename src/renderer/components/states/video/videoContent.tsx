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
 * @file VideoContent.tsx
 * @description 视频播放上岛卡片 — 显示视频名称与来源软件图标
 * @author 鸡哥
 */

import '../../../styles/video/video-state.css';
import { useShallow } from 'zustand/react/shallow';
import useIslandStore from '../../../store/slices';
import useMarqueeOverflow from '../expand/pages/songTab/hooks/useMarqueeOverflow';
import type { CSSProperties, ReactElement } from 'react';

/**
 * 视频播放状态卡片
 * @description 与歌词态同等尺寸（500×42），单行紧凑布局：软件图标 + 视频名。
 * @returns 视频状态卡片
 */
export default function VideoContent(): ReactElement {
  const videoInfo = useIslandStore(useShallow((store) => store.videoInfo));
  /** 标题过长时滚动播放 */
  const { outerRef, innerRef, overflow } = useMarqueeOverflow(videoInfo?.title ?? '');

  if (!videoInfo) {
    return <div className="video-state-content" />;
  }

  return (
    <div className="video-state-content">
      {videoInfo.iconDataUrl ? (
        <img className="video-state-icon no-filter" src={videoInfo.iconDataUrl} alt="" draggable={false} />
      ) : (
        <div className="video-state-icon video-state-icon-placeholder">▶</div>
      )}
      <div ref={outerRef} className="video-state-title-wrap">
        <span ref={innerRef}
          className={overflow > 0 ? 'video-state-title scrolling' : 'video-state-title'}
          style={overflow > 0
            ? { '--marquee-dist': `${-overflow}px`, '--marquee-dur': `${Math.max(4, overflow / 40)}s` } as CSSProperties
            : undefined}
        >
          {videoInfo.title}
        </span>
      </div>
    </div>
  );
}
