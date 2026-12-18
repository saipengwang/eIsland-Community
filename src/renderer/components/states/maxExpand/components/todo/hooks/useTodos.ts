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
 * @file useTodos.ts
 * @description Todo 模块状态管理 hook：加载、持久化、增删改查等全部逻辑。
 * @author 鸡哥
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import { LOCAL_STORAGE_KEY, STORE_KEY } from '../config/todoConfig';
import { normalizeTodos, persistTodos } from '../utils/todoUtils';
import { getTodoStartDate, parseTodoDate } from '../utils/todoCalendarUtils';
import type { Priority, Size, TodoItem, UseTodosReturn } from '../types/todoTypes';

/**
 * Todo 模块状态管理 hook
 * @description 封装 TodoTab 的全部状态与操作逻辑
 * @returns 待办列表数据、各类输入状态与增删改查操作方法的集合
 */
export default function useTodos(): UseTodosReturn {
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [input, setInput] = useState('');
  const [priority, setPriority] = useState<Priority | undefined>(undefined);
  const [size, setSize] = useState<Size | undefined>(undefined);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [subInput, setSubInput] = useState('');
  const [subPriority, setSubPriority] = useState<Priority | undefined>(undefined);
  const [subSize, setSubSize] = useState<Size | undefined>(undefined);
  const skipPersistOnceRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const subInputRef = useRef<HTMLInputElement>(null);

  /** 启动时从文件加载（回退到 localStorage） */
  useEffect(() => {
    let cancelled = false;
    const applyTodos = (data: unknown): void => {
      if (!Array.isArray(data)) return;
      skipPersistOnceRef.current = true;
      setTodos(normalizeTodos(data as TodoItem[]));
    };

    window.api.storeRead(STORE_KEY).then((data) => {
      if (cancelled) return;
      if (Array.isArray(data) && data.length > 0) {
        setTodos(normalizeTodos(data as TodoItem[]));
      } else {
        // 回退：从 localStorage 迁移旧数据
        try {
          const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
          if (raw) {
            const items = normalizeTodos(JSON.parse(raw) as TodoItem[]);
            setTodos(items);
            window.api.storeWrite(STORE_KEY, items).catch(() => {});
          }
        } catch { /* noop */ }
      }
      setLoaded(true);
    }).catch(() => {
      // IPC 失败，从 localStorage 兜底
      try {
        const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
        if (raw) setTodos(normalizeTodos(JSON.parse(raw) as TodoItem[]));
      } catch { /* noop */ }
      if (!cancelled) setLoaded(true);
    });

    const unsub = window.api.onSettingsChanged((channel: string, value: unknown) => {
      if (cancelled) return;
      if (channel === `store:${STORE_KEY}`) {
        applyTodos(value);
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  /** todos 变化时持久化（跳过初始空状态） */
  useEffect(() => {
    if (!loaded) return;
    if (skipPersistOnceRef.current) {
      skipPersistOnceRef.current = false;
      return;
    }
    persistTodos(todos);
  }, [todos, loaded]);

  /** 更新状态的便捷方法 */
  const update = useCallback((updater: (prev: TodoItem[]) => TodoItem[]): void => {
    setTodos(updater);
  }, []);

  /** 添加待办 */
  const handleAdd = (): void => {
    const text = input.trim();
    if (!text) return;
    const now = Date.now();
    update((prev) => [...prev, { text, priority, size, id: now, done: false, createdAt: now, description: '', subTodos: [] }]);
    setInput('');
    setPriority(undefined);
    setSize(undefined);
    requestAnimationFrame(() => {
      listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
    });
  };

  /** 回车添加
   * @param e - 输入框的键盘事件
   */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') { e.preventDefault(); handleAdd(); }
  };

  /** 切换完成
   * @param id - 要切换完成状态的待办 ID
   */
  const toggleDone = (id: number): void => {
    update((prev) => prev.map((t) => t.id === id ? { ...t, done: !t.done } : t));
  };

  /** 删除
   * @param id - 要删除的待办 ID
   */
  const removeTodo = (id: number): void => {
    update((prev) => prev.filter((t) => t.id !== id));
    if (expandedId === id) setExpandedId(null);
  };

  /** 展开/收起
   * @param id - 要展开或收起的待办 ID
   */
  const toggleExpand = (id: number): void => {
    setExpandedId((prev) => prev === id ? null : id);
    setSubInput('');
    setSubPriority(undefined);
    setSubSize(undefined);
  };

  /** 保存非空主任务标题，保留日期、描述、子任务等字段。
   * @param id - 目标待办 ID
   * @param value - 新标题文本，去除首尾空白后为空则忽略
   */
  const saveTitle = (id: number, value: string): void => {
    const text = value.trim();
    if (!text) return;
    // eslint-disable-next-line object-shorthand -- 展开对象中简写前移会改变覆盖语义，longhand 保语义
    update((prev) => prev.map((todo) => todo.id === id ? { ...todo, text: text } : todo));
  };

  /** 只更新指定子任务的非空标题。
   * @param parentId - 所属主待办的 ID
   * @param subId - 目标子任务的 ID
   * @param value - 新标题文本，去除首尾空白后为空则忽略
   */
  const saveSubTitle = (parentId: number, subId: number, value: string): void => {
    const text = value.trim();
    if (!text) return;
    update((prev) => prev.map((todo) => todo.id === parentId
      // eslint-disable-next-line object-shorthand -- 展开对象中简写前移会改变覆盖语义，longhand 保语义
      ? { ...todo, subTodos: (todo.subTodos ?? []).map((sub) => sub.id === subId ? { ...sub, text: text } : sub) }
      : todo));
  };

  /** 直接编辑描述时同步保存，避免切换条目丢失草稿。
   * @param id - 目标待办 ID
   * @param description - 新的描述文本
   */
  const saveDesc = (id: number, description: string): void => {
    // eslint-disable-next-line object-shorthand -- 展开对象中简写前移会改变覆盖语义，longhand 保语义
    update((prev) => prev.map((todo) => todo.id === id ? { ...todo, description: description } : todo));
  };

  /** 截止日期按本地日历保存，不能早于任务创建日期。
   * @param id - 目标待办 ID
   * @param dueDate - 截止日期文本，空字符串表示清除截止日期
   */
  const setDueDate = (id: number, dueDate: string): void => {
    if (dueDate && !parseTodoDate(dueDate)) return;
    update((prev) => prev.map((todo) => {
      if (todo.id !== id || (dueDate && dueDate < getTodoStartDate(todo))) return todo;
      return { ...todo, dueDate: dueDate || undefined };
    }));
  };

  /** 添加子待办
   * @param parentId - 要添加子待办的主待办 ID
   */
  const addSubTodo = (parentId: number): void => {
    const text = subInput.trim();
    if (!text) return;
    update((prev) => prev.map((t) => {
      if (t.id !== parentId) return t;
      const subs = t.subTodos ?? [];
      return { ...t, subTodos: [...subs, { text, id: Date.now(), done: false, priority: subPriority, size: subSize }] };
    }));
    setSubInput('');
    setSubPriority(undefined);
    setSubSize(undefined);
    requestAnimationFrame(() => subInputRef.current?.focus());
  };

  /** 切换子待办完成
   * @param parentId - 子待办所属主待办的 ID
   * @param subId - 要切换完成状态的子待办 ID
   */
  const toggleSubDone = (parentId: number, subId: number): void => {
    update((prev) => prev.map((t) => {
      if (t.id !== parentId) return t;
      return { ...t, subTodos: (t.subTodos ?? []).map((s) => s.id === subId ? { ...s, done: !s.done } : s) };
    }));
  };

  /** 删除子待办
   * @param parentId - 子待办所属主待办的 ID
   * @param subId - 要删除的子待办 ID
   */
  const removeSubTodo = (parentId: number, subId: number): void => {
    update((prev) => prev.map((t) => {
      if (t.id !== parentId) return t;
      return { ...t, subTodos: (t.subTodos ?? []).filter((s) => s.id !== subId) };
    }));
  };

  const doneCount = todos.filter((t) => t.done).length;
  const undoneCount = todos.length - doneCount;
  const p0Count = todos.filter((t) => !t.done && t.priority === 'P0').length;
  const p1Count = todos.filter((t) => !t.done && t.priority === 'P1').length;
  const p2Count = todos.filter((t) => !t.done && t.priority === 'P2').length;

  return {
    todos,
    input, setInput,
    priority, setPriority,
    size, setSize,
    expandedId,
    subInput, setSubInput,
    subPriority, setSubPriority,
    subSize, setSubSize,
    inputRef, listRef, subInputRef,
    doneCount, undoneCount,
    p0Count, p1Count, p2Count,
    handleAdd, handleKeyDown,
    toggleDone, removeTodo, toggleExpand,
    saveTitle, saveSubTitle, saveDesc, setDueDate,
    addSubTodo, toggleSubDone, removeSubTodo,
  };
}
