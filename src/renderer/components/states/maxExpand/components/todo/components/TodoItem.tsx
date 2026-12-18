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
 * @file TodoItem.tsx
 * @description 待办条目组件：标题行 + 展开详情（描述编辑、子任务列表）。
 * @author 鸡哥
 */

import { useId, type CSSProperties, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SvgIcon } from '../../../../../../utils/SvgIcon';
import { PRIORITIES, SIZES } from '../config/todoConfig';
import { formatCreatedTime } from '../utils/todoUtils';
import TodoSubItem from './todoSubItem';
import TodoTitleInput from './todoTitleInput';
import TodoScheduleEditor from './todoScheduleEditor';
import type { TodoItemProps } from '../types/todoTypes';

/**
 * 显示单条待办的标题行，展开后可编辑描述和管理子任务
 * @param props - 组件整体入参
 * @param props.todo - 当前待渲染的待办条目数据
 * @param props.todos - 全部待办条目列表，供日程编辑器解析关联日期使用
 * @param props.isExpanded - 当前条目是否处于展开状态
 * @param props.subInput - 新建子任务输入框的当前文本
 * @param props.setSubInput - 更新子任务输入框文本的回调
 * @param props.subPriority - 新建子任务当前选中的紧急程度
 * @param props.setSubPriority - 更新子任务紧急程度的回调
 * @param props.subSize - 新建子任务当前选中的事件大小
 * @param props.setSubSize - 更新子任务事件大小的回调
 * @param props.subInputRef - 子任务输入框的 DOM 引用，用于展开时聚焦
 * @param props.onToggleDone - 切换当前待办完成状态的回调
 * @param props.onRemove - 删除当前待办的回调
 * @param props.onToggleExpand - 展开或收起当前待办详情的回调
 * @param props.onSaveTitle - 保存当前待办标题的回调
 * @param props.onSaveSubTitle - 保存子任务标题的回调
 * @param props.onSaveDesc - 保存当前待办描述的回调
 * @param props.onSetDueDate - 设置当前待办截止日期的回调
 * @param props.onAddSubTodo - 为当前待办添加子任务的回调
 * @param props.onToggleSubDone - 切换子任务完成状态的回调
 * @param props.onRemoveSubTodo - 删除子任务的回调
 * @returns 待办条目的 React 元素，包含标题行与可折叠的详情区
 */
export default function TodoItem({
  todo, todos, isExpanded,
  subInput, setSubInput, subPriority, setSubPriority, subSize, setSubSize, subInputRef,
  onToggleDone, onRemove, onToggleExpand, onSaveTitle, onSaveSubTitle, onSaveDesc, onSetDueDate,
  onAddSubTodo, onToggleSubDone, onRemoveSubTodo,
}: TodoItemProps): ReactElement {
  const { t } = useTranslation();
  const detailId = useId();
  const subs = todo.subTodos ?? [];
  const subDone = subs.filter((s) => s.done).length;

  return (
    <div className={`expand-todo-item ${todo.done ? 'done' : ''} ${isExpanded ? 'expanded' : ''}`}>
      {/* 标题行 */}
      <div className="expand-todo-row">
        <button className="expand-todo-check"
          onClick={(e) => { e.stopPropagation(); onToggleDone(todo.id); }}
          aria-pressed={todo.done}
          aria-label={todo.done
            ? t('todo.markUndone', { defaultValue: '标记未完成' })
            : t('todo.markDone', { defaultValue: '标记完成' })}
        >
          {todo.done ? '✓' : ''}
        </button>
        <div className="expand-todo-body"
          role="button"
          tabIndex={0}
          aria-label={isExpanded ? t('todo.collapse') : t('todo.expand')}
          aria-expanded={isExpanded}
          aria-controls={detailId}
          onClick={() => onToggleExpand(todo.id)}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              onToggleExpand(todo.id);
            }
          }}
        >
          <span className="expand-todo-summary">
            <TodoTitleInput className="expand-todo-text"
              text={todo.text}
              label={t('todo.editTitle')}
              onSave={(text) => onSaveTitle(todo.id, text)}
            />
            {todo.priority && (
              <span className="expand-todo-priority-badge"
                style={{ '--tag-color': PRIORITIES.find((p) => p.value === todo.priority)?.color } as CSSProperties}
              >
                {todo.priority}
              </span>
            )}
            {todo.size && (
              <span className="expand-todo-size-badge"
                style={{ '--tag-color': SIZES.find((s) => s.value === todo.size)?.color } as CSSProperties}
              >
                {todo.size}
              </span>
            )}
            {subs.length > 0 && (
              <span className="expand-todo-progress-wrap">
                <span className="expand-todo-progress-bar">
                  <span className="expand-todo-progress-fill" style={{ width: `${subs.length > 0 ? (subDone / subs.length) * 100 : 0}%` }} />
                </span>
                <span className="expand-todo-progress-label">{subDone}/{subs.length}</span>
              </span>
            )}
            {todo.dueDate && <span className="expand-todo-deadline-badge">{t('todo.deadline')} {todo.dueDate}</span>}
            <span className="expand-todo-time">{formatCreatedTime(todo.createdAt ?? todo.id)}</span>
          </span>
          {todo.description && (
            <span className="expand-todo-desc-preview" aria-hidden={isExpanded} title={todo.description}>{todo.description}</span>
          )}
        </div>
        <button className="expand-todo-delete"
          type="button"
          title={t('todo.delete')}
          onClick={(e) => { e.stopPropagation(); onRemove(todo.id); }}
          aria-label={t('todo.delete', { defaultValue: '删除' })}
        >
          <img className="expand-todo-delete-icon-img" src={SvgIcon.DELETE} alt="" draggable={false} />
        </button>
      </div>

      {/* 保留详情节点以播放收起动画，折叠时禁用交互并释放共享输入框引用。 */}
      <div id={detailId}
        className="expand-todo-collapse"
        aria-hidden={!isExpanded}
        inert={!isExpanded}
      >
        <div className="expand-todo-collapse-inner">
          <div className="expand-todo-detail" onClick={(e) => e.stopPropagation()}>
            {/* 描述区域 */}
            <TodoScheduleEditor todo={todo}
              todos={todos}
              onSaveDesc={onSaveDesc}
              onSetDueDate={onSetDueDate}
            />

            {/* 子待办区域 */}
            <div className="expand-todo-subs">
              {/* 添加子待办 */}
              <div className="expand-todo-sub-add">
                <input ref={isExpanded ? subInputRef : undefined}
                  className="expand-todo-sub-input"
                  type="text"
                  placeholder={t('todo.addSubPlaceholder', { defaultValue: '添加子任务...' })}
                  aria-label={t('todo.addSubPlaceholder')}
                  value={subInput}
                  onChange={(e) => setSubInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); onAddSubTodo(todo.id); }
                  }}
                />
                <div className="expand-todo-selector">
                  {PRIORITIES.map((p) => (
                    <button key={p.value}
                      className={`expand-todo-tag ${subPriority === p.value ? 'active' : ''}`}
                      style={{ '--tag-color': p.color } as CSSProperties}
                      onClick={() => setSubPriority(subPriority === p.value ? undefined : p.value)}
                      aria-pressed={subPriority === p.value}
                      title={t('todo.priorityTitle', { label: p.label })}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="expand-todo-selector">
                  {SIZES.map((s) => (
                    <button key={s.value}
                      className={`expand-todo-tag size ${subSize === s.value ? 'active' : ''}`}
                      style={{ '--tag-color': s.color } as CSSProperties}
                      onClick={() => setSubSize(subSize === s.value ? undefined : s.value)}
                      aria-pressed={subSize === s.value}
                      title={t('todo.sizeTitle', { label: s.label })}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <button className="expand-todo-sub-add-btn" disabled={!subInput.trim()} onClick={() => onAddSubTodo(todo.id)}>{t('todo.add')}</button>
              </div>
              {subs.length > 0 && (
                <div className="expand-todo-sub-list">
                  <div className="expand-todo-subs-header">{t('todo.subtasks')}</div>
                  {subs.map((sub) => (
                    <TodoSubItem key={sub.id}
                      sub={sub}
                      parentId={todo.id}
                      onToggleSubDone={onToggleSubDone}
                      onRemoveSubTodo={onRemoveSubTodo}
                      onSaveSubTitle={onSaveSubTitle}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
