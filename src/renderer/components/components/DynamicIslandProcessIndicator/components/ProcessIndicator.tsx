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
 * @file ProcessIndicator.tsx
 * @description 分段进度条组件，每段代表一个步骤
 * @author 鸡哥
 */

import PROGRESS_ANIMATION_MS from '../config';
import useProcessIndicator from '../hooks/useProcessIndicator';
import type { CSSProperties, ReactElement } from 'react';
import type { ProcessIndicatorProps } from '../types';
import '../styles/process-indicator.css';

/**
 * 分段进度条：白色分段进度条，已完成步骤高亮，当前步骤从左至白色填充，未完成步骤微弱显示
 * @param root0 - 整体入参
 * @param root0.total - 步骤总段数
 * @param root0.current - 当前所在步骤序号
 * @returns 分段进度条组件。
 */
export default function ProcessIndicator({ total, current }: ProcessIndicatorProps): ReactElement {
  const segments = useProcessIndicator(total, current);
  const style = { '--process-indicator-duration': `${PROGRESS_ANIMATION_MS}ms` } as CSSProperties;

  return (
    <div className="process-indicator" style={style}>
      {segments.map((segment, i) => (
        <div key={i}
          className={`process-indicator-segment ${segment.status}${segment.motion !== 'none' ? ` ${segment.motion}` : ''}`}
        />
      ))}
    </div>
  );
}
