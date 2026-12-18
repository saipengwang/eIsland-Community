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
 * @file MaxExpandContentLazy.tsx
 * @description MaxExpand 性能模式懒加载内容实现。
 * @author 鸡哥
 */

import { Suspense, lazy } from 'react';
import { MaxExpandContentShell } from './maxExpandContentShell';
import type { ReactElement } from 'react';
import type { MaxExpandTab } from '../../../store/types';

const AiChatTab = lazy(() => import('./components/agent/components/aiChatTab').then((module) => ({ default: module.AiChatTab })));
const TodoTab = lazy(() => import('./components/todo/components/todoTab'));
const UrlFavoritesTab = lazy(() => import('./components/urlFavorites'));
const LocalFileSearchTab = lazy(() => import('./components/localFileSearch/components/localFileSearchTab'));
const ClipboardHistoryTab = lazy(() => import('./components/clipBoardHistory'));
const AlbumTab = lazy(() => import('./components/album/components/albumTab'));
const MailTab = lazy(() => import('./components/mail'));
const SettingsTab = lazy(() => import('./components/setting'));
const CountdownTab = lazy(() => import('./components/countdown'));
const MemoTab = lazy(() => import('./components/memo/components/memoTab'));
const AlarmTab = lazy(() => import('./components/alarm/components/alarmTab'));
const ToolboxTab = lazy(() => import('./components/toolbox').then((module) => ({ default: module.ToolboxTab })));
const MiniGameTab = lazy(() => import('./components/miniGame'));
const StockTab = lazy(() => import('./components/stock').then((module) => ({ default: module.StockTab })));
const CliTab = lazy(() => import('./components/cli'));
const CalculatorTab = lazy(() => import('./components/calculator'));
const WorldClockTab = lazy(() => import('./components/worldClock'));
const CalendarTab = lazy(() => import('./components/calendar'));
const SongTab = lazy(() => import('./components/song'));

function renderLazyActiveTab(activeTab: MaxExpandTab, loadingFallback: ReactElement, contentReady: boolean): ReactElement | null {
  if (!contentReady) return loadingFallback;
  let content: ReactElement | null = null;
  if (activeTab === 'aiChat') content = <AiChatTab />;
  if (activeTab === 'todo') content = <TodoTab />;
  if (activeTab === 'urlFavorites') content = <UrlFavoritesTab />;
  if (activeTab === 'localFileSearch') content = <LocalFileSearchTab />;
  if (activeTab === 'clipboardHistory') content = <ClipboardHistoryTab />;
  if (activeTab === 'album') content = <AlbumTab />;
  if (activeTab === 'mail') content = <MailTab />;
  if (activeTab === 'memo') content = <MemoTab />;
  if (activeTab === 'countdown') content = <CountdownTab />;
  if (activeTab === 'alarm') content = <AlarmTab />;
  if (activeTab === 'toolbox') content = <ToolboxTab />;
  if (activeTab === 'miniGame') content = <MiniGameTab />;
  if (activeTab === 'stock') content = <StockTab />;
  if (activeTab === 'cli') content = <CliTab />;
  if (activeTab === 'calculator') content = <CalculatorTab />;
  if (activeTab === 'worldClock') content = <WorldClockTab />;
  if (activeTab === 'calendar') content = <CalendarTab />;
  if (activeTab === 'song') content = <SongTab />;
  if (activeTab === 'settings') content = <SettingsTab />;
  return <Suspense fallback={loadingFallback}>{content}</Suspense>;
}

/**
 * 渲染 MaxExpand 的懒加载内容（性能模式）。
 * @returns 渲染懒加载内容的 React 元素
 */
export default function MaxExpandContentLazy(): ReactElement {
  return <MaxExpandContentShell renderActiveTab={renderLazyActiveTab} performanceModeEnabled />;
}
