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
 * @file SettingsPageNavigation.tsx
 * @description 设置页面 - 右侧可展开分页导航
 * @author 鸡哥
 */

import { type ReactElement } from 'react';
import { SvgIcon } from '../../../../../../utils/SvgIcon';

interface SettingsPageNavigationProps<PageKey extends string> {
  activePage: PageKey;
  expanded: boolean;
  pages: readonly PageKey[];
  pageLabels: Record<PageKey, string>;
  navigationLabel: string;
  onSelectPage: (page: PageKey) => void;
}

interface SettingsPageNavigationToggleProps {
  expanded: boolean;
  label: string;
  onToggle: () => void;
}

/**
 * 渲染设置分页导航的展开或收起按钮。
 * @param expanded - 展开/收起按钮的入参
 * @param expanded.expanded - 导航当前是否展开
 * @param expanded.label - 按钮的无障碍标签文案
 * @param expanded.onToggle - 点击按钮切换展开状态的回调
 * @returns 标题栏导航开关按钮的 React 元素
 */
export function SettingsPageNavigationToggle({
  expanded,
  label,
  onToggle,
}: SettingsPageNavigationToggleProps): ReactElement {
  return (
    <button className="settings-page-navigation-toggle"
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      <img className="settings-page-navigation-toggle-icon"
        src={expanded ? SvgIcon.EXPAND : SvgIcon.COLLAPSE}
        alt=""
        aria-hidden="true"
      />
    </button>
  );
}

/**
 * 渲染位于页面内容右侧的可展开分页导航，展开时挤压主内容区域并展示分页按钮列表。
 * @param activePage - 分页导航的入参
 * @param activePage.activePage - 当前激活的分页键
 * @param activePage.expanded - 导航当前是否展开
 * @param activePage.pages - 可用分页键列表
 * @param activePage.pageLabels - 分页键到展示文案的映射
 * @param activePage.navigationLabel - 导航区域的无障碍标签文案
 * @param activePage.onSelectPage - 点击分页按钮切换分页的回调
 * @returns 位于页面右侧的分页导航 React 元素
 */
export function SettingsPageNavigation<PageKey extends string>({
  activePage,
  expanded,
  pages,
  pageLabels,
  navigationLabel,
  onSelectPage,
}: SettingsPageNavigationProps<PageKey>): ReactElement {
  return (
    <nav className={`settings-page-navigation${expanded ? ' expanded' : ''}`}
      aria-label={navigationLabel}
      aria-hidden={!expanded}
    >
      {expanded && (
        <div className="settings-page-navigation-menu">
          {pages.map((page) => (
            <button key={page}
              className={`settings-page-navigation-item${activePage === page ? ' active' : ''}`}
              type="button"
              onClick={() => onSelectPage(page)}
              aria-current={activePage === page ? 'page' : undefined}
            >
              {pageLabels[page]}
            </button>
          ))}
        </div>
      )}
    </nav>
  );
}
