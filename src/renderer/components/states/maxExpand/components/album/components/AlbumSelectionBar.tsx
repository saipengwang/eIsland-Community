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
 * @file AlbumSelectionBar.tsx
 * @description 相册底部多选工具条：全选、清除、批量删除、取消。
 * @author 鸡哥
 */

import { useTranslation } from 'react-i18next';
import type { ReactElement } from 'react';
import type { AlbumSelectionBarProps } from '../types/albumTypes';

/**
 * 相册底部多选工具条：展示已选数量，并提供全选可见项、清除选择、批量删除与退出多选模式的操作。
 * @param root0 - 整体入参
 * @param root0.selectMode - 是否处于多选模式
 * @param root0.selectedCount - 当前已选中的图片数量
 * @param root0.filteredCount - 当前筛选后可见的图片数量
 * @param root0.allVisibleSelected - 是否已全选当前可见图片
 * @param root0.onSelectAllVisible - 切换全选/取消全选当前可见图片的回调
 * @param root0.onClearSelection - 清空已选图片的回调
 * @param root0.onRemoveSelected - 批量删除已选图片的回调
 * @param root0.onToggleSelectMode - 退出多选模式的回调
 * @returns 相册底部多选工具条元素
 */
export default function AlbumSelectionBar({
  selectMode, selectedCount, filteredCount, allVisibleSelected,
  onSelectAllVisible, onClearSelection, onRemoveSelected, onToggleSelectMode,
}: AlbumSelectionBarProps): ReactElement {
  const { t } = useTranslation();

  return (
    <div className={`album-selection-bar${selectMode ? ' album-selection-bar--open' : ''}`} aria-hidden={!selectMode}>
      <span className="album-selection-bar-count">
        {selectedCount > 0
          ? t('albumTab.selection.selectedCount', { count: selectedCount })
          : t('albumTab.selection.hint')}
      </span>
      <button className="album-selection-bar-btn"
        type="button"
        onClick={onSelectAllVisible}
        disabled={filteredCount === 0}
        tabIndex={selectMode ? 0 : -1}
      >
        {allVisibleSelected ? t('albumTab.actions.unselectAllVisible') : t('albumTab.actions.selectAllVisible')}
      </button>
      <button className="album-selection-bar-btn"
        type="button"
        onClick={onClearSelection}
        disabled={selectedCount === 0}
        tabIndex={selectMode ? 0 : -1}
      >
        {t('albumTab.actions.clearSelection')}
      </button>
      <button className="album-selection-bar-btn album-selection-bar-btn--danger"
        type="button"
        onClick={onRemoveSelected}
        disabled={selectedCount === 0}
        tabIndex={selectMode ? 0 : -1}
      >
        {t('albumTab.actions.removeSelected')}
      </button>
      <button className="album-selection-bar-btn"
        type="button"
        onClick={onToggleSelectMode}
        tabIndex={selectMode ? 0 : -1}
      >
        {t('albumTab.actions.cancelSelect')}
      </button>
    </div>
  );
}
