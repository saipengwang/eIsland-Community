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
 * @file AboutSettingsPageDots.tsx
 * @description 设置页面 - 关于软件分页导航组件
 * @author 鸡哥
 */

import { useTranslation } from 'react-i18next';
import { SettingsPageNavigation } from '../../settingsPageNavigation';
import type { ReactElement } from 'react';

export type AboutSettingsPageKey = 'development' | 'feedback' | 'feedbackHistory';

interface AboutSettingsPageDotsProps {
  aboutPage: AboutSettingsPageKey;
  expanded: boolean;
  aboutPages: AboutSettingsPageKey[];
  pageLabels: Record<AboutSettingsPageKey, string>;
  setAboutPage: (page: AboutSettingsPageKey) => void;
}

/**
 * 关于设置页分页标签导航组件：渲染"关于"页各分页的切换按钮。
 *
 * @param root0 - 整体入参
 * @param root0.aboutPage - 当前激活的关于页分页键
 * @param root0.expanded - 设置窗口是否处于展开状态
 * @param root0.aboutPages - 关于页所有分页键列表
 * @param root0.pageLabels - 分页键到显示文案的映射
 * @param root0.setAboutPage - 切换关于页分页的回调
 * @returns 分页标签按钮组
 */
export function AboutSettingsPageDots({
  aboutPage,
  expanded,
  aboutPages,
  pageLabels,
  setAboutPage,
}: AboutSettingsPageDotsProps): ReactElement {
  const { t } = useTranslation();

  return (
    <SettingsPageNavigation activePage={aboutPage}
      expanded={expanded}
      pages={aboutPages}
      pageLabels={pageLabels}
      navigationLabel={t('settings.about.pagination')}
      onSelectPage={setAboutPage}
    />
  );
}
