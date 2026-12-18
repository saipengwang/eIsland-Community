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
 * @file ShortcutsWidget.tsx
 * @description Overview 快捷启动小组件，展示用户配置的应用快捷方式并支持拖拽排序。
 * @author 鸡哥
 */

import { useShallow } from 'zustand/react/shallow';
import { useTranslation } from 'react-i18next';
import useIslandStore from '../../../../../../../store/slices';
import type { DragEvent, ReactElement } from 'react';
import type { AppShortcut } from '../../utils/overviewUtils';

interface ShortcutsWidgetProps {
  apps: AppShortcut[];
  dragIndex: number | null;
  dragOverIndex: number | null;
  onOpenApp: (path: string) => void;
  onDragStart: (event: DragEvent, index: number) => void;
  onDragOver: (event: DragEvent, index: number) => void;
  onDrop: (event: DragEvent, index: number) => void;
  onDragEnd: () => void;
}

/**
 * 快捷启动小组件，展示用户配置的应用快捷方式并支持拖拽排序。
 * @param root0 - 组件入参
 * @param root0.apps - 已配置的应用快捷方式列表
 * @param root0.dragIndex - 正在拖拽的应用索引，未拖拽时为 null
 * @param root0.dragOverIndex - 当前拖拽悬停的目标索引，未悬停时为 null
 * @param root0.onOpenApp - 点击快捷方式启动应用的回调
 * @param root0.onDragStart - 拖拽开始事件回调
 * @param root0.onDragOver - 拖拽悬停事件回调
 * @param root0.onDrop - 拖拽放置事件回调
 * @param root0.onDragEnd - 拖拽结束事件回调
 * @returns 渲染快捷启动小组件的 React 元素
 */
export default function ShortcutsWidget({
  apps,
  dragIndex,
  dragOverIndex,
  onOpenApp,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: ShortcutsWidgetProps): ReactElement {
  const { t } = useTranslation();
  const { setExpandTab } = useIslandStore(useShallow((store) => ({
    setExpandTab: store.setExpandTab,
  })));

  return (
    <div className="ov-dash-apps-wrap">
      <div className="ov-dash-apps-header">
        <span className="ov-dash-apps-title clickable" onClick={() => setExpandTab('tools')} title={t('overview.shortcuts.editTitle', { defaultValue: '编辑快捷启动' })}>{t('overview.shortcuts.title', { defaultValue: '快捷启动' })}</span>
        <span className="ov-dash-apps-count">{t('overview.shortcuts.count', { defaultValue: '{{count}} 项', count: apps.length })}</span>
      </div>
      <div className="ov-dash-apps">
        {apps.length === 0 && (
          <div className="ov-dash-apps-empty">{t('overview.shortcuts.emptyHint', { defaultValue: '在系统工具中添加' })}</div>
        )}
        {apps.map((app, index) => (
          <div key={app.id}
            className={`ov-dash-app-item ${dragOverIndex === index ? 'drag-over' : ''} ${dragIndex === index ? 'dragging' : ''}`}
            onClick={() => onOpenApp(app.path)}
            title={app.name}
            draggable
            onDragStart={(event) => onDragStart(event, index)}
            onDragOver={(event) => onDragOver(event, index)}
            onDrop={(event) => onDrop(event, index)}
            onDragEnd={onDragEnd}
          >
            {app.iconBase64 ? (
              <img className="ov-dash-app-icon" src={`data:image/png;base64,${app.iconBase64}`} alt={app.name} />
            ) : (
              <div className="ov-dash-app-icon-placeholder">📂</div>
            )}
            <span className="ov-dash-app-name">{app.name}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
