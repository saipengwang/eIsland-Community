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
 * @file realtimeStt.test.ts
 * @description 实时语音识别引擎工厂分发行为测试。
 * @author 鸡哥
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeSttSession } from '../types/realtimeSttSession';

const leaves = vi.hoisted(() => ({
  local: vi.fn(),
  direct: vi.fn()
}));
vi.mock('../localRealtimeStt', () => ({ startLocalRealtimeStt: leaves.local }));
vi.mock('../tencentDirectStt', () => ({ default: leaves.direct }));

let factory: typeof import('../realtimeStt');
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  factory = await import('../realtimeStt');
});

describe('startRealtimeStt engine dispatch', () => {
  const session: RealtimeSttSession = {
    pushAudioFrame: vi.fn(),
    stop: vi.fn()
  };

  it('defaults to the local offline engine when engine is omitted', async () => {
    leaves.local.mockResolvedValue(session);
    const request = { onEvent: vi.fn() };
    await expect(factory.startRealtimeStt(request)).resolves.toBe(session);
    expect(leaves.local).toHaveBeenCalledOnce();
    expect(leaves.direct).not.toHaveBeenCalled();
  });

  it('dispatches to the local offline engine and keeps the request untouched', async () => {
    leaves.local.mockResolvedValue(session);
    const onEvent = vi.fn();
    const request = { onEvent, engine: 'local' as const };
    await expect(factory.startRealtimeStt(request)).resolves.toBe(session);
    expect(leaves.local).toHaveBeenCalledWith(request);
    expect(leaves.direct).not.toHaveBeenCalled();
  });

  it('dispatches to the tencent direct engine with credentials passthrough', async () => {
    leaves.direct.mockResolvedValue(session);
    const tencent = { appId: '1', secretId: '2', secretKey: '3' };
    const onEvent = vi.fn();
    const request = { tencent, onEvent, engine: 'tencent-direct' as const };
    await expect(factory.startRealtimeStt(request)).resolves.toBe(session);
    expect(leaves.direct).toHaveBeenCalledWith(request);
    expect(leaves.local).not.toHaveBeenCalled();
  });
});
