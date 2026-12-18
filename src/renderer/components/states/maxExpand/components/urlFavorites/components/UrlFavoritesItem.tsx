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
 * @file UrlFavoritesItem.tsx
 * @description URL 收藏模块单条收藏项，包含摘要按钮与展开编辑器。
 * @author 鸡哥
 */

import { useTranslation } from 'react-i18next';
import { SvgIcon } from '../../../../../../utils/SvgIcon';
import { getWebsiteFaviconUrl } from '../../../../../../api/site/siteMetaApi';
import type { ReactElement } from 'react';
import type { UrlFavoritesItemProps } from '../types/urlFavoritesTypes';

/**
 * 单条 URL 收藏项：渲染带站点图标的摘要按钮与可展开的 URL/备注/文件夹编辑器，支持拖拽排序
 * @param props - 组件入参
 * @param props.item - 当前收藏项数据，包含 id、URL、网页标题、备注与所属文件夹
 * @param props.isExpanded - 该项的编辑面板是否处于展开状态
 * @param props.isFocused - 该项是否为当前聚焦的收藏项，用于高亮样式
 * @param props.isDragOver - 是否有其它收藏项正拖拽经过本项，用于放置目标高亮
 * @param props.isDragging - 本项是否正在被拖拽中
 * @param props.editUrlInput - 编辑面板中 URL 输入框的当前文本
 * @param props.setEditUrlInput - 更新 URL 输入框文本的回调
 * @param props.editNoteInput - 编辑面板中备注输入框的当前文本
 * @param props.setEditNoteInput - 更新备注输入框文本的回调
 * @param props.editFolderInput - 编辑面板中文件夹输入框的当前文本
 * @param props.setEditFolderInput - 更新文件夹输入框文本的回调
 * @param props.onToggleExpand - 展开或收起该项编辑面板的回调，入参为收藏项数据
 * @param props.onOpen - 在浏览器中打开收藏网址的回调，入参为目标 URL
 * @param props.onSaveEdit - 保存编辑内容的回调，入参为收藏项 id
 * @param props.onRemove - 删除该收藏项的回调，入参为收藏项 id
 * @param props.onDragStart - 拖拽开始时的回调，入参为拖拽事件与收藏项 id
 * @param props.onDragOver - 拖拽经过本项时的回调，入参为拖拽事件与收藏项 id
 * @param props.onDrop - 在本项上放下拖拽内容时的回调，入参为拖拽事件与收藏项 id
 * @param props.onDragEnd - 拖拽结束时的回调
 * @param props.dragMovedRef - 记录拖拽过程中是否发生过移动的引用，用于区分点击与拖拽
 * @returns ReactElement
 */
export default function UrlFavoritesItem({
  item,
  isExpanded,
  isFocused,
  isDragOver,
  isDragging,
  editUrlInput,
  setEditUrlInput,
  editNoteInput,
  setEditNoteInput,
  editFolderInput,
  setEditFolderInput,
  onToggleExpand,
  onOpen,
  onSaveEdit,
  onRemove,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  dragMovedRef,
}: UrlFavoritesItemProps): ReactElement {
  const { t } = useTranslation();

  return (
    <div className={`url-favorites-item${isFocused ? ' url-favorites-item--focused' : ''}${isDragOver ? ' url-favorites-item--drag-over' : ''}${isDragging ? ' url-favorites-item--dragging' : ''}`}
      data-url-favorite-id={item.id}
      onDragOver={(e) => onDragOver(e, item.id)}
      onDrop={(e) => onDrop(e, item.id)}
    >
      <button className="url-favorites-summary"
        type="button"
        draggable
        onDragStart={(e) => onDragStart(e, item.id)}
        onDragEnd={onDragEnd}
        onClick={() => {
          if (dragMovedRef.current) return;
          onToggleExpand(item);
        }}
        title={item.url}
      >
        <img className="url-favorites-favicon" src={getWebsiteFaviconUrl(item.url)} alt="" aria-hidden="true" onError={(e) => { (e.target as HTMLImageElement).src = SvgIcon.LINK; }} />
        <span className="url-favorites-site-name"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onOpen(item.url);
          }}
          title={t('urlFavoritesTab.openWebsiteTitle', { defaultValue: '点击打开网站' })}
        >
          {item.title && item.title !== item.url ? item.title : t('urlFavoritesTab.resolvingTitle', { defaultValue: '读取网页名称中…' })}
        </span>
        <span className="url-favorites-note" title={item.note || t('urlFavoritesTab.noNote', { defaultValue: '未备注' })}>{item.note || t('urlFavoritesTab.noNote', { defaultValue: '未备注' })}</span>
        <span className="url-favorites-folder-label" title={item.folder || t('urlFavoritesTab.folders.uncategorized', { defaultValue: '未分类' })}>
          {item.folder || t('urlFavoritesTab.folders.uncategorized', { defaultValue: '未分类' })}
        </span>
        <span className="url-favorites-expand-indicator">
          {isExpanded
            ? t('urlFavoritesTab.actions.collapse', { defaultValue: '收起' })
            : t('urlFavoritesTab.actions.expand', { defaultValue: '展开' })}
        </span>
      </button>

      <div className={`url-favorites-editor-wrapper${isExpanded ? ' url-favorites-editor-wrapper--open' : ''}`}>
        <div className="url-favorites-editor-inner">
          <div className="url-favorites-editor">
            <div className="url-favorites-editor-row">
              <span className="url-favorites-editor-label">{t('urlFavoritesTab.editor.urlLabel', { defaultValue: 'URL' })}</span>
              <input className="url-favorites-url-input"
                type="text"
                value={editUrlInput}
                onChange={(e) => setEditUrlInput(e.target.value)}
                placeholder={t('urlFavoritesTab.editor.urlPlaceholder', { defaultValue: '编辑 URL' })}
              />
            </div>
            <div className="url-favorites-editor-row">
              <span className="url-favorites-editor-label">{t('urlFavoritesTab.editor.noteLabel', { defaultValue: '备注' })}</span>
              <input className="url-favorites-note-input"
                type="text"
                value={editNoteInput}
                onChange={(e) => setEditNoteInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onSaveEdit(item.id);
                  }
                }}
                placeholder={t('urlFavoritesTab.editor.notePlaceholder', { defaultValue: '输入备注' })}
              />
            </div>
            <div className="url-favorites-editor-row">
              <span className="url-favorites-editor-label">{t('urlFavoritesTab.editor.folderLabel', { defaultValue: '文件夹' })}</span>
              <input className="url-favorites-folder-edit-input"
                type="text"
                value={editFolderInput}
                onChange={(e) => setEditFolderInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onSaveEdit(item.id);
                  }
                }}
                placeholder={t('urlFavoritesTab.editor.folderPlaceholder', { defaultValue: '输入文件夹名称，留空为未分类' })}
                list="url-favorites-folder-options"
              />
            </div>
            <div className="url-favorites-editor-actions">
              <button className="url-favorites-save" type="button" onClick={() => onSaveEdit(item.id)}>
                {t('urlFavoritesTab.actions.save', { defaultValue: '保存' })}
              </button>
              <button className="url-favorites-remove"
                type="button"
                onClick={() => onRemove(item.id)}
                aria-label={t('urlFavoritesTab.actions.removeAria', { defaultValue: '删除 URL 收藏' })}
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
