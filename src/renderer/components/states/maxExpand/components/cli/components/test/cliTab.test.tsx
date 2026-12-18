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
 * @file cliTab.test.tsx
 * @description CliTab 的真实渲染分支、用户交互与边界状态测试。
 * @author 鸡哥
 */

import { describe, expect, it, vi } from 'vitest';
import { render, value, trigger } from '../../../../test/componentHarness';
import Component from '../cliTab';
import SessionSidebar from '../sessionSidebar';
import EventStreamPanel from '../eventStreamPanel';
const store = vi.hoisted(() => ({ cliProvider: 'codex', setCliProvider: vi.fn(), setCli: vi.fn(), softPinIslandActivity: vi.fn() }));
vi.mock('../../../../../../../store/isLandStore', () => ({ default: (selector: (state: typeof store) => unknown) => selector(store) }));
const pinStore = vi.hoisted(() => ({ islandPinnedId: null as string | null, toggleIslandPin: vi.fn() }));
vi.mock('../../../../../../../store/slices', () => ({ default: (selector: (state: typeof pinStore) => unknown) => selector(pinStore) }));
vi.mock('../../hooks/useCliStatus', () => ({ default: () => ({ snapshot: { sessions: [{ id: 's' }] } }) }));
vi.mock('../../hooks/useCliEvents', () => ({ default: () => ({ selectedSession: { title: 'Selected' }, activeSessions: [{}, {}], filteredEvents: [] }) }));
vi.mock('../../hooks/useBulkSelect', () => ({ default: () => ({}) }));
vi.mock('../../hooks/useEventPagination', () => ({ default: () => ({ currentPage: 0, totalPages: 1, pagedEvents: [] }) }));
vi.mock('../../hooks/useSessionPagination', () => ({ useSessionPagination: () => ({ pagedSessions: [{ id: 's' }] }) }));
vi.mock('../../hooks/usePendingPermissions', () => ({ default: () => new Set() }));
vi.mock('@gsap/react', () => ({ useGSAP: vi.fn() }));
describe('CliTab', () => {
  it('wires selected-session, provider and pagination data to both panels', () => {
    const tree = render(Component);
    expect(value(tree, SessionSidebar, 'sessions')).toEqual([{ id: 's' }]);
    expect(value(tree, SessionSidebar, 'totalSessionCount')).toBe(1);
    expect(value(tree, EventStreamPanel, 'provider')).toBe('codex');
    expect(value(tree, EventStreamPanel, 'selectedSessionTitle')).toBe('Selected');
    expect(value(tree, EventStreamPanel, 'activeSessionCount')).toBe(2);
    // 手动切换提供方：写入提供方的同时记录软 pin，防止短时内被评分仲裁抢占。
    const onProviderChange = value(tree, EventStreamPanel, 'onProviderChange') as (next: string) => void;
    onProviderChange('claude');
    expect(store.setCliProvider).toHaveBeenCalledWith('claude');
    expect(store.softPinIslandActivity).toHaveBeenCalledWith('cli:claude');
    const stopPropagation = vi.fn(); trigger(tree, '.cli-tab', 'onClick', { stopPropagation });
    expect(stopPropagation).toHaveBeenCalledOnce();
  });
});
