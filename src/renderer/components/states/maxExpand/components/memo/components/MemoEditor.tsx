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
 * @file MemoEditor.tsx
 * @description 备忘录右侧编辑面板 — 标题栏、标签编辑、Markdown 工作区、时间戳
 * @author 鸡哥
 */

import ReactMarkdown from 'react-markdown';
import { useTranslation } from 'react-i18next';
import remarkGfm from 'remark-gfm';
import { SvgIcon } from '../../../../../../utils/SvgIcon';
import { formatTime } from '../utils/memoUtils';
import type { MemoEditorProps } from '../types/memoTypes';

/**
 * 备忘录右侧编辑面板：渲染标题输入、Markdown 视图切换、标签编辑、书签/置顶/删除操作及创建/更新时间戳
 * @param props - 组件入参整体
 * @param props.selectedMemo - 当前选中的备忘录对象，包含 id、标题、内容、标签、书签/置顶状态与时间戳
 * @param props.tagInput - 标签输入框的当前文本
 * @param props.setTagInput - 更新标签输入框文本的回调
 * @param props.tagEditorOpen - 标签编辑面板是否处于展开状态
 * @param props.setTagEditorOpen - 切换标签编辑面板展开/收起状态的回调
 * @param props.viewMode - Markdown 工作区当前视图模式（编辑、预览或分屏）
 * @param props.setViewMode - 切换 Markdown 工作区视图模式的回调
 * @param props.editorScroll - 内容编辑区当前滚动偏移量（left 与 top 像素值）
 * @param props.setEditorScroll - 更新内容编辑区滚动偏移量的回调，用于同步高亮镜像层位移
 * @param props.editorRef - 内容 textarea 的 DOM 引用，供外部控制滚动与聚焦
 * @param props.titleRef - 标题输入框的 DOM 引用，供外部控制聚焦
 * @param props.contentPlaceholder - 内容编辑区为空时显示的占位文案
 * @param props.markdownPreviewContent - 用于 Markdown 预览渲染的源文本
 * @param props.markdownEditorMirror - 编辑器语法高亮镜像层的 React 节点，叠加在 textarea 上呈现着色效果
 * @param props.viewModes - 可选的 Markdown 视图模式列表，每项含模式 id 与显示标签
 * @param props.handleDelete - 删除指定备忘录的回调，入参为备忘录 id
 * @param props.handleToggleBookmark - 切换指定备忘录书签状态的回调，入参为备忘录 id
 * @param props.handleTogglePin - 切换指定备忘录置顶状态的回调，入参为备忘录 id
 * @param props.handleTitleChange - 备忘录标题变更时的回调，入参为备忘录 id 与新标题文本
 * @param props.handleContentChange - 备忘录内容变更时的回调，入参为备忘录 id 与新内容文本
 * @param props.handleAddTag - 为指定备忘录添加标签的回调，入参为备忘录 id，标签取自标签输入框
 * @param props.handleRemoveTag - 移除指定备忘录某个标签的回调，入参为备忘录 id 与待移除标签名
 * @returns 备忘录编辑面板的 JSX 元素
 */
export default function MemoEditor({
  selectedMemo,
  tagInput,
  setTagInput,
  tagEditorOpen,
  setTagEditorOpen,
  viewMode,
  setViewMode,
  editorScroll,
  setEditorScroll,
  editorRef,
  titleRef,
  contentPlaceholder,
  markdownPreviewContent,
  markdownEditorMirror,
  viewModes,
  handleDelete,
  handleToggleBookmark,
  handleTogglePin,
  handleTitleChange,
  handleContentChange,
  handleAddTag,
  handleRemoveTag,
}: MemoEditorProps): React.ReactElement {
  const { t } = useTranslation();

  return (
    <div className="memo-tab-editor">
      <div className="memo-tab-editor-toolbar">
        <input ref={titleRef}
          className="memo-tab-editor-title"
          type="text"
          placeholder={t('maxExpand.memo.titlePlaceholder', { defaultValue: '标题' })}
          value={selectedMemo.title}
          onChange={(e) => handleTitleChange(selectedMemo.id, e.target.value)}
        />
        <div className="memo-tab-editor-actions">
          <div className="memo-tab-markdown-toolbar" role="group" aria-label={t('maxExpand.memo.markdownModeGroup', { defaultValue: 'Markdown 视图模式' })}>
            {viewModes.map((mode) => (
              <button key={mode.id}
                className={`memo-tab-markdown-mode ${viewMode === mode.id ? 'memo-tab-markdown-mode--active' : ''}`}
                type="button"
                onClick={() => setViewMode(mode.id)}
              >
                {mode.label}
              </button>
            ))}
          </div>
          <button className={`memo-tab-editor-tag-toggle ${tagEditorOpen ? 'memo-tab-editor-tag-toggle--active' : ''}`}
            type="button"
            onClick={() => setTagEditorOpen((open) => !open)}
            title={t('maxExpand.memo.editTags', { defaultValue: '编辑标签' })}
            aria-label={t('maxExpand.memo.editTags', { defaultValue: '编辑标签' })}
            aria-expanded={tagEditorOpen}
          >
            #
          </button>
          <button className={`memo-tab-editor-bookmark ${selectedMemo.bookmarked ? 'memo-tab-editor-bookmark--active' : ''}`}
            type="button"
            onClick={() => handleToggleBookmark(selectedMemo.id)}
            title={selectedMemo.bookmarked ? t('maxExpand.memo.unbookmark', { defaultValue: '取消书签' }) : t('maxExpand.memo.bookmark', { defaultValue: '标记书签' })}
          >
            <img src={selectedMemo.bookmarked ? SvgIcon.BOOKMARK_ON : SvgIcon.BOOKMARK} alt="bookmark" width="14" height="14" draggable={false} />
          </button>
          <button className={`memo-tab-editor-pin ${selectedMemo.pinned ? 'memo-tab-editor-pin--active' : ''}`}
            type="button"
            onClick={() => handleTogglePin(selectedMemo.id)}
            title={selectedMemo.pinned ? t('maxExpand.memo.unpin', { defaultValue: '取消置顶' }) : t('maxExpand.memo.pin', { defaultValue: '置顶' })}
          >
            <img src={SvgIcon.PIN_ON_TOP} alt="pin" width="14" height="14" draggable={false} />
          </button>
          <button className="memo-tab-editor-delete"
            type="button"
            onClick={() => handleDelete(selectedMemo.id)}
            title={t('maxExpand.memo.delete', { defaultValue: '删除' })}
          >
            <img src={SvgIcon.DELETE} alt="delete" width="14" height="14" draggable={false} />
          </button>
        </div>
      </div>
      <div className={`memo-tab-editor-tag-panel ${tagEditorOpen ? 'memo-tab-editor-tag-panel--open' : ''}`}>
        <div className="memo-tab-editor-tag-row">
          <div className="memo-tab-editor-tags">
            {selectedMemo.tags.length === 0 ? (
              <span className="memo-tab-editor-tag-empty">
                {t('maxExpand.memo.noTags', { defaultValue: '暂无标签' })}
              </span>
            ) : selectedMemo.tags.map((tag) => (
              <button key={tag}
                className="memo-tab-editor-tag"
                type="button"
                onClick={() => handleRemoveTag(selectedMemo.id, tag)}
                title={t('maxExpand.memo.removeTag', { defaultValue: '移除标签' })}
              >
                #{tag}
                <span className="memo-tab-editor-tag-remove">×</span>
              </button>
            ))}
          </div>
          <div className="memo-tab-tag-input-group">
            <input className="memo-tab-tag-input"
              type="text"
              placeholder={t('maxExpand.memo.tagPlaceholder', { defaultValue: '添加标签' })}
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddTag(selectedMemo.id);
                }
              }}
            />
            <button className="memo-tab-tag-add-btn"
              type="button"
              onClick={() => handleAddTag(selectedMemo.id)}
              title={t('maxExpand.memo.addTag', { defaultValue: '添加标签' })}
            >
              #+
            </button>
          </div>
        </div>
      </div>
      <div className={`memo-tab-markdown-workspace memo-tab-markdown-workspace--${viewMode}`}>
        {(viewMode === 'edit' || viewMode === 'split') && (
          <div className="memo-tab-markdown-editor-pane">
            <div className="memo-tab-markdown-editor-mirror"
              aria-hidden="true"
              style={{ transform: `translate(${-editorScroll.left}px, ${-editorScroll.top}px)` }}
            >
              {markdownEditorMirror}
            </div>
            <textarea ref={editorRef}
              className="memo-tab-editor-content"
              placeholder={contentPlaceholder}
              value={selectedMemo.content}
              spellCheck={false}
              onChange={(e) => handleContentChange(selectedMemo.id, e.target.value)}
              onScroll={(e) => setEditorScroll({ left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop })}
            />
          </div>
        )}
        {(viewMode === 'preview' || viewMode === 'split') && (
          <div className="memo-tab-markdown-preview-pane">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {markdownPreviewContent}
            </ReactMarkdown>
          </div>
        )}
      </div>
      <div className="memo-tab-editor-footer">
        <span>{t('maxExpand.memo.created', { defaultValue: '创建于' })} {formatTime(selectedMemo.createdAt)}</span>
        <span>{t('maxExpand.memo.updated', { defaultValue: '更新于' })} {formatTime(selectedMemo.updatedAt)}</span>
      </div>
    </div>
  );
}
