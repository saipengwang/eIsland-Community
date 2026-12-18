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
 * @file UrlFavoritesFolderPanel.tsx
 * @description URL 收藏模块文件夹管理面板，包含文件夹筛选、新建与清空。
 * @author 鸡哥
 */

import { useTranslation } from 'react-i18next';
import type { ReactElement } from 'react';
import type { UrlFavoritesFolderPanelProps } from '../types/urlFavoritesTypes';

/**
 * URL 收藏文件夹管理面板：提供全部/各文件夹筛选、新建文件夹输入与清空当前分类操作。
 * @param props - 整体入参
 * @param props.folderToolsOpen - 文件夹工具区是否展开（控制面板展开样式）
 * @param props.folders - 已有的文件夹名称列表，用于渲染筛选按钮与输入建议
 * @param props.activeFolder - 当前选中的文件夹名称（空字符串表示全部）
 * @param props.setActiveFolder - 切换当前筛选文件夹的回调，参数为目标文件夹名称
 * @param props.newFolderInput - 新建文件夹输入框的当前文本
 * @param props.setNewFolderInput - 更新新建文件夹输入框文本的回调
 * @param props.onCreateFolder - 点击新建按钮或在输入框回车时创建文件夹的回调
 * @param props.onClearFolder - 清空指定文件夹内收藏的回调，参数为目标文件夹名称
 * @returns URL 收藏文件夹管理面板的 React 元素
 */
export default function UrlFavoritesFolderPanel({
  folderToolsOpen,
  folders,
  activeFolder,
  setActiveFolder,
  newFolderInput,
  setNewFolderInput,
  onCreateFolder,
  onClearFolder,
}: UrlFavoritesFolderPanelProps): ReactElement {
  const { t } = useTranslation();

  return (
    <div id="url-favorites-folder-panel"
      className={`url-favorites-folder-bar${folderToolsOpen ? ' url-favorites-folder-bar--open' : ''}`}
    >
      <datalist id="url-favorites-folder-options">
        {folders.map((folder) => <option key={folder} value={folder} />)}
      </datalist>
      <button className={`url-favorites-folder-chip${activeFolder === '' ? ' url-favorites-folder-chip--active' : ''}`}
        type="button"
        onClick={() => setActiveFolder('')}
      >
        {t('urlFavoritesTab.folders.all', { defaultValue: '全部' })}
      </button>
      {folders.map((folder) => (
        <button key={folder}
          className={`url-favorites-folder-chip${activeFolder === folder ? ' url-favorites-folder-chip--active' : ''}`}
          type="button"
          onClick={() => setActiveFolder(folder)}
          title={folder}
        >
          {folder}
        </button>
      ))}
      <input className="url-favorites-folder-input"
        type="text"
        value={newFolderInput}
        onChange={(e) => setNewFolderInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onCreateFolder();
          }
        }}
        placeholder={t('urlFavoritesTab.folders.newPlaceholder', { defaultValue: '新建文件夹' })}
      />
      <button className="url-favorites-folder-add" type="button" onClick={onCreateFolder}>
        {t('urlFavoritesTab.folders.create', { defaultValue: '新建' })}
      </button>
      {activeFolder ? (
        <button className="url-favorites-folder-clear" type="button" onClick={() => onClearFolder(activeFolder)}>
          {t('urlFavoritesTab.folders.clearCurrent', { defaultValue: '清空当前分类' })}
        </button>
      ) : null}
    </div>
  );
}
