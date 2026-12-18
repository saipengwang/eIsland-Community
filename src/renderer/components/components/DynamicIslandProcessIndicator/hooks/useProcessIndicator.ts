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
 * @file useProcessIndicator.ts
 * @description 分段进度条状态管理 hook
 * @author 鸡哥
 */

import { useLayoutEffect, useRef } from 'react';
import createProcessSegments from '../utils/processIndicatorSegments';
import type { ProcessSegment, RenderedProgress } from '../types';

/**
 * 分段进度条状态管理
 * 追踪进度变化，生成各分段状态，支持前进/后退动画
 * @param total - 总分段数
 * @param current - 当前完成的分段数
 * @returns 各分段的渲染状态数组
 */
export default function useProcessIndicator(total: number, current: number): ProcessSegment[] {
  const previousRef = useRef<RenderedProgress | null>(null);
  const previousProgress = previousRef.current?.total === total ? previousRef.current : null;
  const segments = createProcessSegments(total, current, previousProgress);

  useLayoutEffect(() => {
    previousRef.current = { current, total };
  }, [current, total]);

  return segments;
}
