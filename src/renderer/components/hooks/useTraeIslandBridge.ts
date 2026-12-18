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
 * @file useTraeIslandBridge.ts
 * @description Trae CLI 上岛桥接：会话活动的提交/撤回由 CLI 状态 Hook 统一仲裁，
 * 这里仅检测用户主动关闭 Trae 常驻卡（cli→idle 且活动仍在注册表），记录抑制标记避免被下次快照重拉。
 * @author 鸡哥
 */

import { useEffect, useRef } from 'react';
import useIslandStore from '../../store/isLandStore';
import type { IslandState } from './useDynamicIslandShell';

/**
 * 监听岛态从 Trae CLI 卡回到空闲的转换：若 Trae 活动仍活跃（仍在注册表），
 * 说明是用户主动关闭，调用 dismissIslandPrimary 抑制同一活动自动重拉；
 * 若活动已结束被仲裁撤回，则注册表中已无该活动，不做抑制。
 * @param state - 当前岛形态状态。
 */
export default function useTraeIslandBridge(state: IslandState): void {
  const prevStateRef = useRef(state);

  useEffect(() => {
    const previous = prevStateRef.current;
    prevStateRef.current = state;
    if (previous !== 'cli' || state !== 'idle') return;
    const store = useIslandStore.getState();
    if (store.cliProvider !== 'trae') return;
    if (!store.islandActivities.some((activity) => activity.id === 'cli:trae')) return;
    store.dismissIslandPrimary();
  }, [state]);
}
