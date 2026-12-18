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
 * @file DynamicIslandBackground.tsx
 * @description 灵动岛背景渲染组件（图片/视频）。
 * @author 鸡哥
 */

import type { JSX, MutableRefObject, ReactEventHandler } from 'react';

type IslandBgMediaType = 'image' | 'video';

interface DynamicIslandBackgroundProps {
  bgMedia: { type: IslandBgMediaType; previewUrl: string } | null;
  bgVideoElementRef: MutableRefObject<HTMLVideoElement | null>;
  bgVideoHwDecode: boolean;
  bgVideoMuted: boolean;
  bgVideoVolume: number;
  bgVideoFit: 'cover' | 'contain';
  onVideoLoadedMetadata: ReactEventHandler<HTMLVideoElement>;
  onVideoCanPlay: ReactEventHandler<HTMLVideoElement>;
}

/**
 * 渲染灵动岛背景层，按配置显示背景图片或背景视频。
 * @param props - 灵动岛背景渲染参数
 * @param props.bgMedia - 背景媒体资源（类型与预览地址），为空时不渲染任何背景内容
 * @param props.bgVideoElementRef - 背景视频元素的可变引用
 * @param props.bgVideoHwDecode - 是否启用视频硬件解码
 * @param props.bgVideoMuted - 是否强制静音播放
 * @param props.bgVideoVolume - 背景视频音量（小于等于 0 时静音）
 * @param props.bgVideoFit - 背景视频的画面适配方式（cover/contain）
 * @param props.onVideoLoadedMetadata - 视频元数据加载完成时的事件处理函数
 * @param props.onVideoCanPlay - 视频可以开始播放时的事件处理函数
 * @returns 灵动岛背景层节点
 */
export default function DynamicIslandBackground({
  bgMedia,
  bgVideoElementRef,
  bgVideoHwDecode,
  bgVideoMuted,
  bgVideoVolume,
  bgVideoFit,
  onVideoLoadedMetadata,
  onVideoCanPlay,
}: DynamicIslandBackgroundProps): JSX.Element {
  return (
    <div className="island-bg-layer" id="island-bg-layer">
      {bgMedia?.type === 'video' && (
        <video key={`${bgMedia.previewUrl}-${bgVideoHwDecode ? 'hw' : 'sw'}`}
          ref={bgVideoElementRef}
          className="island-bg-video"
          src={bgMedia.previewUrl}
          muted={bgVideoMuted || bgVideoVolume <= 0}
          playsInline
          preload="metadata"
          disableRemotePlayback
          style={{ objectFit: bgVideoFit, imageRendering: bgVideoHwDecode ? undefined : 'auto' }}
          onLoadedMetadata={onVideoLoadedMetadata}
          onCanPlay={onVideoCanPlay}
        />
      )}
    </div>
  );
}
