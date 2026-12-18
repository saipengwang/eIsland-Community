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
 * @file HoverContent.tsx
 * @description Hover 状态内容组件
 * @author 鸡哥
 */

import useHover from '../hooks/useHover';
import HoverForm from './hoverForm';
import type { ReactElement } from 'react';
import type { HoverContentProps } from '../types';
import '../../../../styles/hover/hover.css';

/**
 * Hover 状态内容组件，接入 useHover 状态并渲染 Hover 表单
 * @param props - Hover 状态所需的展示数据与交互入口
 * @returns Hover 状态的 DOM 结构
 */
export default function HoverContent(props: HoverContentProps): ReactElement {
  const hover = useHover(props);
  return (
    <HoverForm fullTimeStr={hover.fullTimeStr}
      lunarStr={hover.lunarStr}
      t={hover.t}
      hoverTab={hover.hoverTab}
      setHoverTab={hover.setHoverTab}
      setExpanded={hover.setExpanded}
      contentRef={hover.contentRef}
      getDotLabel={hover.getDotLabel}
    />
  );
}
