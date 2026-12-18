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
 * @file TodoList.tsx
 * @description Todo 列表容器组件：简洁空状态 + 待办条目列表。
 * @author 鸡哥
 */

import { useTranslation } from 'react-i18next';
import TodoItem from './todoItem';
import type { ReactElement } from 'react';
import type { TodoListProps } from '../types/todoTypes';

/**
 * 空状态时显示简短提示，有待办时渲染条目列表
 * @param props - 组件整体入参
 * @param props.todos - 待展示的待办条目列表
 * @param props.expandedId - 当前展开的待办条目 id，无展开项时为 null
 * @param props.subInput - 新建子任务输入框的当前文本
 * @param props.setSubInput - 更新子任务输入框文本的回调
 * @param props.subPriority - 新建子任务当前选中的紧急程度
 * @param props.setSubPriority - 更新子任务紧急程度的回调
 * @param props.subSize - 新建子任务当前选中的事件大小
 * @param props.setSubSize - 更新子任务事件大小的回调
 * @param props.subInputRef - 子任务输入框的 DOM 引用，用于展开时聚焦
 * @param props.listRef - 列表容器的 DOM 引用
 * @param props.onToggleDone - 切换待办完成状态的回调
 * @param props.onRemove - 删除待办的回调
 * @param props.onToggleExpand - 展开或收起待办详情的回调
 * @param props.onSaveTitle - 保存待办标题的回调
 * @param props.onSaveSubTitle - 保存子任务标题的回调
 * @param props.onSaveDesc - 保存待办描述的回调
 * @param props.onSetDueDate - 设置待办截止日期的回调
 * @param props.onAddSubTodo - 为待办添加子任务的回调
 * @param props.onToggleSubDone - 切换子任务完成状态的回调
 * @param props.onRemoveSubTodo - 删除子任务的回调
 * @returns 待办列表容器的 React 元素
 */
export default function TodoList({
  todos, expandedId,
  subInput, setSubInput, subPriority, setSubPriority, subSize, setSubSize, subInputRef,
  listRef,
  onToggleDone, onRemove, onToggleExpand, onSaveTitle, onSaveSubTitle, onSaveDesc, onSetDueDate,
  onAddSubTodo, onToggleSubDone, onRemoveSubTodo,
}: TodoListProps): ReactElement {
  const { t } = useTranslation();

  return (
    <div className="expand-todo-list" ref={listRef}>
      {todos.length === 0 && (
        <div className="expand-todo-empty">{t('todo.empty')}</div>
      )}
      {todos.map((todo) => (
        <TodoItem key={todo.id}
          todo={todo}
          todos={todos}
          isExpanded={expandedId === todo.id}
          subInput={subInput}
          setSubInput={setSubInput}
          subPriority={subPriority}
          setSubPriority={setSubPriority}
          subSize={subSize}
          setSubSize={setSubSize}
          subInputRef={subInputRef}
          onToggleDone={onToggleDone}
          onRemove={onRemove}
          onToggleExpand={onToggleExpand}
          onSaveTitle={onSaveTitle}
          onSaveSubTitle={onSaveSubTitle}
          onSaveDesc={onSaveDesc}
          onSetDueDate={onSetDueDate}
          onAddSubTodo={onAddSubTodo}
          onToggleSubDone={onToggleSubDone}
          onRemoveSubTodo={onRemoveSubTodo}
        />
      ))}
    </div>
  );
}
