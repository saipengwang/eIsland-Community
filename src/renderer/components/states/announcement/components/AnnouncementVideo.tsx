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
 * @file AnnouncementVideo.tsx
 * @description 公告 B站视频嵌入组件
 * @author 鸡哥
 */

import { BILIBILI_PLAYER_URL, VIDEO_DEFAULTS } from '../config/announcementVideoDefaults';
import type { ReactElement } from 'react';
import type { AnnouncementVideoProps } from '../types/announcementVideo.types';

/**
 * 嵌入 B站播放器 iframe，按参数拼接播放器地址并渲染固定比例的视频容器。
 * @param props - 视频播放参数
 * @param props.bvid - B站视频的 BV 号
 * @param props.cid - 视频分 P 的 cid（提供后用于精确定位分 P）
 * @param props.page - 视频分 P 序号，默认为第 1 个分 P
 * @param props.className - 追加到外层容器的自定义样式类名
 * @param props.autoplay - 是否自动播放
 * @param props.showDanmaku - 是否显示弹幕
 * @param props.startTime - 起播时间点（秒），大于 0 时生效
 * @param props.aspectRatio - 容器高度与宽度的比例（用于撑出播放区域）
 * @returns B站播放器容器节点
 */
export default function AnnouncementVideo({
  bvid,
  cid,
  page = VIDEO_DEFAULTS.PAGE,
  className = '',
  autoplay = VIDEO_DEFAULTS.AUTOPLAY,
  showDanmaku = VIDEO_DEFAULTS.SHOW_DANMAKU,
  startTime = VIDEO_DEFAULTS.START_TIME,
  aspectRatio = VIDEO_DEFAULTS.ASPECT_RATIO,
}: AnnouncementVideoProps): ReactElement {
  const params = new URLSearchParams({
    bvid,
    page: page.toString(),
    high_quality: '1',
    danmaku: showDanmaku ? '1' : '0',
    autoplay: autoplay ? '1' : '0',
    as_wide: '1',
    ...(cid && { cid }),
    ...(startTime > 0 && { t: startTime.toString() }),
  });

  const src = `${BILIBILI_PLAYER_URL}?${params.toString()}`;

  return (
    <div className={`announcement-video-wrapper ${className}`.trim()}>
      <div className="announcement-video-container"
        style={{
          position: 'relative',
          paddingTop: `${aspectRatio * 100}%`,
          overflow: 'hidden',
          borderRadius: 10,
          backgroundColor: '#000',
        }}
      >
        <iframe className="announcement-video-iframe"
          src={src}
          allowFullScreen
          scrolling="no"
          frameBorder={0}
          title="announcement-video"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            border: 'none',
          }}
          loading="lazy"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        />
      </div>
    </div>
  );
}
