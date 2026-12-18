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
 * @file sttAsync.test.ts
 * @description withTimeout 超时工具单元测试。
 * @author 鸡哥
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import withTimeout from '../sttAsync';

afterEach(() => {
  vi.useRealTimers();
});

describe('withTimeout', () => {
  it('resolves with the original value when the promise settles in time', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 1000, '超时')).resolves.toBe('ok');
  });

  it('rejects with the timeout message when the promise hangs', async () => {
    vi.useFakeTimers();
    const hung = new Promise<string>(() => undefined);
    const assertion = expect(withTimeout(hung, 5000, '状态读取超时')).rejects.toThrow('状态读取超时');
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
  });

  it('propagates the original rejection without waiting for the timeout', async () => {
    await expect(withTimeout(Promise.reject(new Error('原始失败')), 10_000, '超时')).rejects.toThrow('原始失败');
  });
});
