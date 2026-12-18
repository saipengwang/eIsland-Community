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
 * @file localRealtimeStt.test.ts
 * @description 本地离线语音识别会话停止收尾与模型加载超时清理测试。
 * @author 鸡哥
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeRecognizer {
  handlers: Record<string, (message: unknown) => void>;
  remove: ReturnType<typeof vi.fn>;
  retrieveFinalResult: ReturnType<typeof vi.fn>;
  acceptWaveformFloat: ReturnType<typeof vi.fn>;
  on: (name: string, callback: (message: unknown) => void) => void;
}

interface FakeModelInstance {
  terminate: ReturnType<typeof vi.fn>;
}

const state = vi.hoisted(() => ({
  recognizers: [] as unknown[],
  models: [] as unknown[],
  autoLoad: true,
}));

vi.mock('vosk-browser', () => {
  /**
   * 创建模拟的 vosk 识别器实例。
   * @returns 记录事件回调的模拟识别器。
   */
  function createRecognizer(): FakeRecognizer {
    const recognizer: FakeRecognizer = {
      handlers: {},
      remove: vi.fn(),
      retrieveFinalResult: vi.fn(),
      acceptWaveformFloat: vi.fn(),
      on(name, callback) {
        recognizer.handlers[name] = callback;
      },
    };
    state.recognizers.push(recognizer);
    return recognizer;
  }

  /**
   * 模拟 vosk 模型上的识别器构造函数。
   * @returns 新建的模拟识别器。
   */
  function createKaldiRecognizer() {
    return createRecognizer();
  }

  class FakeModel {
    handlers: Record<string, (message: unknown) => void> = {};

    terminate = vi.fn();

    KaldiRecognizer = createKaldiRecognizer;

    /**
     * 创建模拟模型并按配置触发加载完成事件。
     */
    constructor() {
      state.models.push(this);
      if (state.autoLoad) {
        queueMicrotask(() => this.handlers.load?.({ event: 'load', result: true }));
      }
    }

    /**
     * 注册模型事件回调。
     * @param name - 事件名。
     * @param callback - 事件处理函数。
     */
    on(name: string, callback: (message: unknown) => void): void {
      this.handlers[name] = callback;
    }
  }

  return { Model: FakeModel };
});

const api = {
  sttModelStatus: vi.fn().mockResolvedValue({ phase: 'ready', progress: 100, message: '' }),
  sttModelArchiveUrl: vi.fn().mockResolvedValue({
    url: 'http://127.0.0.1:17862/model.tar.gz',
    ping: 'http://127.0.0.1:17862/ping',
  }),
};

let startLocalRealtimeStt: typeof import('../localRealtimeStt').startLocalRealtimeStt;

/**
 * 构造测试用启动请求。
 * @returns 带事件回调的启动请求。
 */
function makeRequest() {
  return { onEvent: vi.fn(), onClose: vi.fn() };
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.resetModules();
  state.autoLoad = true;
  state.recognizers.length = 0;
  state.models.length = 0;
  vi.stubGlobal('window', { api });
  ({ startLocalRealtimeStt } = await import('../localRealtimeStt'));
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('startLocalRealtimeStt lifecycle', () => {
  it('keeps recognizer alive after stop to deliver the trailing result before release', async () => {
    const request = makeRequest();
    const session = await startLocalRealtimeStt(request);
    const recognizer = state.recognizers.at(-1) as FakeRecognizer;
    session.stop();
    expect(recognizer.retrieveFinalResult).toHaveBeenCalledOnce();
    expect(recognizer.remove).not.toHaveBeenCalled();
    // 模拟 worker 异步回传收尾结果
    recognizer.handlers.result({ event: 'result', result: { text: '最后一句' } });
    expect(request.onEvent).toHaveBeenCalledWith({ type: 'final', text: '最后一句' });
    await vi.advanceTimersByTimeAsync(300);
    expect(recognizer.remove).toHaveBeenCalledOnce();
    expect(request.onClose).toHaveBeenCalledOnce();
  });

  it('terminates the pending model instance when loading times out and retries on next start', async () => {
    state.autoLoad = false;
    const started = startLocalRealtimeStt(makeRequest());
    const assertion = expect(started).rejects.toThrow('本地识别模型加载超时');
    await vi.advanceTimersByTimeAsync(90_000);
    await assertion;
    const stale = state.models.at(-1) as FakeModelInstance;
    expect(stale.terminate).toHaveBeenCalledOnce();
    // 失败后清空单例缓存，下一次启动应重新创建模型实例
    state.autoLoad = true;
    await expect(startLocalRealtimeStt(makeRequest())).resolves.toBeTruthy();
    expect(state.models.length).toBe(2);
  });
});
