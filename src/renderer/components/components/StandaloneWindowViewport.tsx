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
 * @file StandaloneWindowViewport.tsx
 * @description 独立窗口内容视口组件。
 * @author 鸡哥
 */

import { lazy, Suspense, type ComponentType, type JSX, type LazyExoticComponent } from 'react';
import { useTranslation } from 'react-i18next';
import type { WindowTab } from '../config/standaloneWindowConfig';

const TodoTab = lazy(() => import('../states/maxExpand/components/todo/components/todoTab'));
const CountdownTab = lazy(() => import('../states/maxExpand/components/countdown'));
const UrlFavoritesTab = lazy(() => import('../states/maxExpand/components/urlFavorites'));
const AlbumTab = lazy(() => import('../states/maxExpand/components/album/components/albumTab'));
const MailTab = lazy(() => import('../states/maxExpand/components/mail'));
const LocalFileSearchTab = lazy(() => import('../states/maxExpand/components/localFileSearch/components/localFileSearchTab'));
const ClipboardHistoryTab = lazy(() => import('../states/maxExpand/components/clipBoardHistory'));
const SettingsTab = lazy(() => import('../states/maxExpand/components/setting'));
const MemoTab = lazy(() => import('../states/maxExpand/components/memo/components/memoTab'));
const AlarmTab = lazy(() => import('../states/maxExpand/components/alarm/components/alarmTab'));
const ToolboxTab = lazy(() => import('../states/maxExpand/components/toolbox').then((module) => ({ default: module.ToolboxTab })));
const MusicProvidersLoginContent = lazy(() => import('../states/musicProvidersLogin'));
const FileTransferContent = lazy(() => import('../states/fileTransfer'));

type LazyPage = LazyExoticComponent<ComponentType>;

/** 普通标签页与页面组件的映射；settings 由 resolvePage 单独处理 */
const TAB_PAGES: Record<Exclude<WindowTab, 'settings'>, LazyPage> = {
  todo: TodoTab,
  countdown: CountdownTab,
  urlFavorites: UrlFavoritesTab,
  album: AlbumTab,
  mail: MailTab,
  localFileSearch: LocalFileSearchTab,
  clipboardHistory: ClipboardHistoryTab,
  memo: MemoTab,
  alarm: AlarmTab,
  toolbox: ToolboxTab,
};

/** settings 标签页下需替换 SettingsTab 的岛屿状态页面 */
const SETTINGS_STATE_PAGES: Partial<Record<string, LazyPage>> = {
  musicProvidersLogin: MusicProvidersLoginContent,
  fileTransfer: FileTransferContent,
};

/**
 * 解析当前标签页与岛屿状态对应的页面组件。
 * @param activeTab - 当前激活的标签页。
 * @param state - 当前岛屿状态。
 * @returns 待渲染的懒加载页面组件。
 */
function resolvePage(activeTab: WindowTab, state: string): LazyPage {
  if (activeTab === 'settings') return SETTINGS_STATE_PAGES[state] ?? SettingsTab;
  return TAB_PAGES[activeTab];
}

interface StandaloneWindowViewportProps {
  activeTab: WindowTab;
  state: string;
}

/**
 * 根据标签页渲染独立窗口内容。
 * @param root0 - 视口渲染参数。
 * @param root0.activeTab - 当前激活的标签页。
 * @param root0.state - 当前岛屿状态。
 * @returns 独立窗口内容视口节点。
 */
export default function StandaloneWindowViewport({ activeTab, state }: StandaloneWindowViewportProps): JSX.Element {
  const { t } = useTranslation();
  const Page = resolvePage(activeTab, state);
  return (
    <div className="cw-viewport">
      <Suspense fallback={<div role="status">{t('standalone.loading')}</div>}>
        <Page />
      </Suspense>
    </div>
  );
}
