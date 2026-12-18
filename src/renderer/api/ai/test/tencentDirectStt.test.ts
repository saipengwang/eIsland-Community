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
 * @file tencentDirectStt.test.ts
 * @description 腾讯云直连语音识别会话事件订阅与停止收尾流程测试。
 * @author 鸡哥
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import startTencentDirectStt from '../tencentDirectStt';

interface EmittableEvent {
  type: string;
  text?: string;
}

const removeListener = vi.fn();
let emit: ((event: EmittableEvent) => void) | null = null;
let lastSessionId = '';

const api = {
  onSttTencentEvent: vi.fn((sessionId: string, callback: (event: EmittableEvent) => void) => {
    lastSessionId = sessionId;
    emit = callback;
    return removeListener;
  }),
  sttTencentStart: vi.fn().mockResolvedValue({ ok: true }),
  sttTencentPush: vi.fn().mockResolvedValue({ sent: true }),
  sttTencentStop: vi.fn().mockResolvedValue({ stopped: true }),
};

const credentials = { appId: 'app', secretId: 'sid', secretKey: 'key' };

/**
 * 构造测试用启动请求。
 * @returns 带事件回调的启动请求。
 */
function makeRequest() {
  return { tencent: credentials, onEvent: vi.fn(), onOpen: vi.fn(), onClose: vi.fn() };
}

/**
 * 向当前会话注入一条原生事件。
 * @param event - 模拟的服务端事件。
 */
function push(event: EmittableEvent): void {
  if (emit) emit(event);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  emit = null;
  lastSessionId = '';
  vi.stubGlobal('window', { api });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('startTencentDirectStt session lifecycle', () => {
  it('unsubscribes and closes once when the service closes the session proactively', async () => {
    const request = makeRequest();
    await startTencentDirectStt(request);
    expect(lastSessionId).not.toBe('');
    push({ type: 'closed' });
    expect(removeListener).toHaveBeenCalledOnce();
    expect(request.onClose).toHaveBeenCalledOnce();
  });

  it('keeps listener after stop to receive the trailing final result then releases', async () => {
    const request = makeRequest();
    const session = await startTencentDirectStt(request);
    session.stop();
    expect(api.sttTencentStop).toHaveBeenCalledOnce();
    expect(removeListener).not.toHaveBeenCalled();
    push({ type: 'final', text: '收尾一句' });
    expect(request.onEvent).toHaveBeenCalledWith({ type: 'final', text: '收尾一句' });
    await vi.advanceTimersByTimeAsync(300);
    expect(removeListener).toHaveBeenCalledOnce();
    expect(request.onClose).toHaveBeenCalledOnce();
  });

  it('closes once immediately when the service close event arrives during the stop wait', async () => {
    const request = makeRequest();
    const session = await startTencentDirectStt(request);
    session.stop();
    push({ type: 'closed' });
    expect(request.onClose).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(300);
    expect(request.onClose).toHaveBeenCalledOnce();
    expect(removeListener).toHaveBeenCalledOnce();
  });
});
