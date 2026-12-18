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
 * @file useTraeIslandBridge.test.ts
 * @description Trae CLI 收起后抑制同一活动自动重拉的空闲回落测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lifecycleHooks, renderWithHooks, resetLifecycle, runEffects, unmountHooks } from '../../components/test/contentLifecycleHarness';
import { hookMocks } from '../../test/elementHarness';
import useTraeIslandBridge from '../useTraeIslandBridge';
import type { IslandState } from '../useDynamicIslandShell';

/** 岛 store 叶边界：仅暴露回落判定需要的提供方、注册表与 dismiss 间谍。 */
const io = vi.hoisted(() => ({
  cliProvider: 'trae',
  islandActivities: [] as Array<{ id: string }>,
  dismissIslandPrimary: vi.fn(),
}));
vi.mock('../../../store/isLandStore', () => ({ default: { getState: () => io } }));
vi.mock('react', async (load) => ({ ...(await load<typeof import('react')>()), ...hookMocks, ...lifecycleHooks }));

/**
 * 提交真实 Hook 并执行 effect。
 * @param state - 当前岛状态。
 */
function render(state: IslandState): void {
  renderWithHooks(() => useTraeIslandBridge(state));
  runEffects();
}

beforeEach(() => {
  resetLifecycle();
  io.cliProvider = 'trae';
  io.islandActivities = [];
  io.dismissIslandPrimary.mockClear();
});
afterEach(() => { unmountHooks(); });

describe('Trae CLI 空闲回落抑制', () => {
  it('Trae CLI 收起且活动仍在注册表时抑制同一活动自动重拉', () => {
    io.islandActivities = [{ id: 'cli:trae' }];
    render('cli');
    render('idle');
    expect(io.dismissIslandPrimary).toHaveBeenCalledOnce();
  });

  it('活动已撤回时不设置抑制', () => {
    render('cli');
    render('idle');
    expect(io.dismissIslandPrimary).not.toHaveBeenCalled();
  });

  it('其它提供方收起时不设置抑制', () => {
    io.cliProvider = 'claude';
    io.islandActivities = [{ id: 'cli:trae' }];
    render('cli');
    render('idle');
    expect(io.dismissIslandPrimary).not.toHaveBeenCalled();
  });

  it('收起到非空闲态不设置抑制', () => {
    io.islandActivities = [{ id: 'cli:trae' }];
    render('cli');
    render('hover');
    expect(io.dismissIslandPrimary).not.toHaveBeenCalled();
  });

  it('初始挂载不设置抑制', () => {
    io.islandActivities = [{ id: 'cli:trae' }];
    render('idle');
    expect(io.dismissIslandPrimary).not.toHaveBeenCalled();
  });

  it('两次收起分别抑制一次', () => {
    io.islandActivities = [{ id: 'cli:trae' }];
    render('cli');
    render('idle');
    render('cli');
    render('idle');
    expect(io.dismissIslandPrimary).toHaveBeenCalledTimes(2);
  });
});
