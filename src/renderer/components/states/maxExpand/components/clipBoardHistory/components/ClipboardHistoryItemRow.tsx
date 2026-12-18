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
 * @file ClipboardHistoryItemRow.tsx
 * @description 剪贴板历史单条记录行：摘要行 + 展开编辑区。
 * @author 鸡哥
 */

import { useTranslation } from 'react-i18next';
import { SvgIcon } from '../../../../../../utils/SvgIcon';
import { getPreviewText } from '../utils/clipboardHistoryUtils';
import type { ClipboardHistoryItemRowProps } from '../types/clipboardHistoryTypes';
import type { ReactElement } from 'react';

/**
 * 剪贴板历史单条记录行：摘要行提供选中、复制、展开操作，展开后显示可编辑文本区与保存/删除按钮。
 * @param root0 - 整体入参
 * @param root0.item - 当前剪贴板记录（含 id、文本内容与创建时间）
 * @param root0.expanded - 该记录的编辑区是否处于展开状态
 * @param root0.selected - 该记录在多选模式下是否被选中
 * @param root0.selectionMode - 是否处于多选模式（决定是否显示复选框）
 * @param root0.selectionCollapsing - 多选模式是否正在收起（收起过程中不显示选中高亮）
 * @param root0.editText - 编辑区文本框的当前内容
 * @param root0.editTextareaRef - 编辑区文本框元素的引用，用于外部控制焦点等
 * @param root0.onToggleSelect - 切换该记录选中状态的回调，参数为记录 id
 * @param root0.onCopy - 将该记录内容复制到系统剪贴板的回调，参数为记录对象
 * @param root0.onToggleExpand - 展开或收起该记录编辑区的回调，参数为记录对象
 * @param root0.onEditTextChange - 编辑区文本变化时的回调，参数为新的文本内容
 * @param root0.onEditTextareaRef - 编辑区文本框挂载/变更时上报元素引用的回调
 * @param root0.onSaveEdit - 保存编辑内容的回调，参数为记录 id
 * @param root0.onRemove - 删除该记录的回调，参数为记录 id
 * @returns 剪贴板历史单条记录行的 React 元素
 */
export default function ClipboardHistoryItemRow({
  item,
  expanded,
  selected,
  selectionMode,
  selectionCollapsing,
  editText,
  editTextareaRef,
  onToggleSelect,
  onCopy,
  onToggleExpand,
  onEditTextChange,
  onEditTextareaRef,
  onSaveEdit,
  onRemove,
}: ClipboardHistoryItemRowProps): ReactElement {
  const { t } = useTranslation();

  return (
    <div className={`clipboard-history-item${selectionMode && !selectionCollapsing && selected ? ' clipboard-history-item--selected' : ''}`}>
      <div className={`clipboard-history-summary-row${selectionMode ? ' clipboard-history-summary-row--selecting' : ''}${selectionCollapsing ? ' clipboard-history-summary-row--collapsing' : ''}`}>
        {selectionMode ? (
          <label className="clipboard-history-item-check">
            <input type="checkbox"
              checked={selected}
              onChange={() => onToggleSelect(item.id)}
              aria-label={t('clipboardHistoryTab.actions.selectItemAria', { defaultValue: '选择该剪贴板记录' })}
            />
          </label>
        ) : null}
        <button className="clipboard-history-copy"
          type="button"
          onClick={() => onCopy(item)}
          aria-label={t('clipboardHistoryTab.actions.copyAria', { defaultValue: '复制该记录到剪贴板' })}
          title={t('clipboardHistoryTab.actions.copyTitle', { defaultValue: '复制到剪贴板' })}
        >
          <img src={SvgIcon.COPY} alt="" aria-hidden="true" />
        </button>
        <button className="clipboard-history-summary"
          type="button"
          onClick={() => onToggleExpand(item)}
          title={item.text}
        >
          <span className="clipboard-history-preview">{getPreviewText(item.text)}</span>
          <span className="clipboard-history-time">{new Date(item.createdAt).toLocaleString()}</span>
          <span className="clipboard-history-expand-indicator">
            {expanded
              ? t('clipboardHistoryTab.actions.collapse', { defaultValue: '收起' })
              : t('clipboardHistoryTab.actions.expand', { defaultValue: '展开' })}
          </span>
        </button>
      </div>

      <div className={`clipboard-history-detail-wrapper${expanded ? ' clipboard-history-detail-wrapper--expanded' : ''}`}>
        <div className="clipboard-history-detail-inner">
          <div className="clipboard-history-detail">
            <textarea className="clipboard-history-content"
              value={editText}
              ref={editTextareaRef}
              onChange={(e) => {
                onEditTextChange(e.target.value);
                onEditTextareaRef(e.currentTarget);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  onSaveEdit(item.id);
                }
              }}
            />
            <div className="clipboard-history-actions">
              <button className="clipboard-history-save"
                type="button"
                onClick={() => onSaveEdit(item.id)}
                disabled={!editText.trim()}
              >
                {t('clipboardHistoryTab.actions.save', { defaultValue: '保存' })}
              </button>
              <button className="clipboard-history-remove"
                type="button"
                onClick={() => onRemove(item.id)}
                aria-label={t('clipboardHistoryTab.actions.removeAria', { defaultValue: '删除该剪贴板记录' })}
              >
                ×
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
