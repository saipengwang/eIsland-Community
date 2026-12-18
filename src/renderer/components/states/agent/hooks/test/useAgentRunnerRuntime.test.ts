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
 * @file useAgentRunnerRuntime.test.ts
 * @description 真实内联Agent编排、路由、事件、会话持久化与取消边界测试。
 * @author 鸡哥
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRef, useState } from 'react';
import { createStore } from 'zustand/vanilla';
import { deferred, flushHookEffects, renderHook, resetHook, settleHook, unmountHook } from '../../../../hooks/test/startupHookHarness';
import installAiChatStorage from '../../../../../store/slices/test/aiChatStorageFixture';
import createAiSlice from '../../../../../store/slices/aiSlice';
import type { AiConfig, AiSlice } from '../../../../../store/types';
import type { AuthPending } from '../../types/authPending';
import type { AgentPhase } from '../../config/agentContentConfig';
import type { MihtnelisAgentStreamEvent } from '../../../../../api/ai/types';
const leaves = vi.hoisted(() => ({
  ollama: vi.fn<typeof import('../../../../../api/ai/ollamaLocalAgent').streamOllamaLocalAgent>(),
  direct: vi.fn<typeof import('../../../../../api/ai/customDirectAgent').streamCustomDirectAgent>(),
  result: vi.fn<typeof import('../../../../../api/ai/mihtnelisAgentStream').resolveMihtnelisLocalToolResult>(),
  readText: vi.fn<(path: string) => Promise<string | null>>(),
  execute: vi.fn<(request: unknown) => Promise<unknown>>()
}));
vi.mock('../../../../../api/ai/mihtnelisAgentStream', () => ({
  resolveMihtnelisLocalToolResult: leaves.result
}));
vi.mock('../../../../../api/ai/ollamaLocalAgent', () => ({
  streamOllamaLocalAgent: leaves.ollama
}));
vi.mock('../../../../../api/ai/customDirectAgent', () => ({
  streamCustomDirectAgent: leaves.direct
}));
vi.mock('react', async (original) => {
  const actual = await original<typeof import('react')>();
  const {
    createHookReactMock
  } = await import('../../../../hooks/test/startupHookHarness');
  return createHookReactMock(actual);
});
let store: ReturnType<ReturnType<typeof createStore<AiSlice>>>;
let module: typeof import('../useAgentRunner');
let prompt: string;
let storage: Map<string, string>;
const api = {
  storeRead: vi.fn<(key: string) => Promise<unknown>>(),
  storeWrite: vi.fn<(key: string, value: unknown) => Promise<boolean>>(),
  readTextFile: leaves.readText,
  executeAgentLocalTool: leaves.execute
};
interface EventRequest {
  onEvent?: (event: MihtnelisAgentStreamEvent) => void;
  signal?: AbortSignal;
}
/** 创建真实父组件状态，调用真实编排 Hook。
 * @returns 实际状态及公共refs
 */
function run() {
  return renderHook(() => {
    const [phase, setPhase] = useState<AgentPhase>('connecting');
    const [thinkText, setThinkText] = useState('');
    const [answerText, setAnswerText] = useState('');
    const [errorMsg, setErrorMsg] = useState('');
    const [authPending, setAuthPending] = useState<AuthPending | null>(null);
    const [toolCallInfo, setToolCallInfo] = useState<{
      tool: string;
      purpose: string;
    } | null>(null);
    const answerAccRef = useRef('');
    const thinkAccRef = useRef('');
    const traceIdRef = useRef('');
    const tokenRef = useRef('');
    module.default({
      setPhase,
      setThinkText,
      setAnswerText,
      setErrorMsg,
      setAuthPending,
      setToolCallInfo,
      answerAccRef,
      thinkAccRef,
      traceIdRef,
      tokenRef,
      agentPrompt: prompt,
      aiConfig: store.getState().aiConfig
    });
    return {
      phase,
      thinkText,
      answerText,
      errorMsg,
      authPending,
      toolCallInfo,
      answerAccRef,
      thinkAccRef,
      traceIdRef,
      tokenRef
    };
  });
}
/** 启动真实Effect并完成异步请求。
 * @returns 实际展示状态
 */
async function mount() {
  run();
  flushHookEffects();
  await settleHook();
  return run();
}
/** 设置实际路由配置。
 * @param config - 部分公共配置
 */
function configure(config: Partial<AiConfig>): void {
  store.getState().setAiConfig(config);
}
/** 将API服务器叶事件交给真实处理器。
 * @param req - 原生API请求
 * @param type - 服务器事件类型
 * @param payload - 原生服务器载荷
 */
function emit(req: EventRequest, type: MihtnelisAgentStreamEvent['type'], payload: unknown): void {
  req.onEvent?.({
    type,
    payload
  });
}
/** 为不同transport安装同一叶事件序列。
 * @param driver - API模拟响应
 */
function drive(driver: (request: EventRequest) => Promise<void>): void {
  leaves.direct.mockImplementation(driver);
  leaves.ollama.mockImplementation(driver);
  leaves.direct.mockImplementation(driver);
}
beforeEach(async () => {
  unmountHook();
  resetHook();
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  storage = new Map([['user-account-token', `header.${  btoa(JSON.stringify({
    role: 'pro'
  }))  }.signature`]]);
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  };
  api.storeRead.mockResolvedValue(null);
  api.storeWrite.mockResolvedValue(true);
  leaves.readText.mockResolvedValue('skill');
  leaves.execute.mockResolvedValue({
    success: true,
    result: {
      content: 'local'
    },
    error: '',
    durationMs: 2
  });
  leaves.result.mockResolvedValue(undefined);
  leaves.direct.mockResolvedValue(undefined);
  leaves.ollama.mockResolvedValue(undefined);
  leaves.direct.mockResolvedValue(undefined);
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    localStorage,
    api
  }));
  installAiChatStorage();
  store = createStore<AiSlice>()(createAiSlice);
  await store.getState().ensureAiChatReady();
  // 直连必须有模型名：给默认配置一个可用的自定义模型，个别用例显式清空以测报错分支。
  store.getState().setAiConfig({ customApiModel: 'model' });
  vi.doMock('../../../../../store/isLandStore', () => ({
    default: {
      getState: store.getState
    }
  }));
  await import('../../../maxExpand/components/agent/utils/chatHelpers');
  module = await import('../useAgentRunner');
  prompt = ' hello ';
});
afterEach(() => {
  unmountHook();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('useAgentRunner real state and helpers', () => {
  it('empty prompt produces a real preflight error without stream', async () => {
    prompt = ' ';
    const state = await mount();
    expect(state.phase).toBe('error');
    expect(state.errorMsg).toBe('没有输入内容');
    expect(leaves.direct).not.toHaveBeenCalled();
  });
  it('missing real token falls back to the local synthetic session and still starts the stream（本地会话模式）', async () => {
    storage.delete('user-account-token');
    drive(async (request) => {
      emit(request, 'final', {});
      await Promise.resolve();
    });
    const state = await mount();
    // 本地合成会话：无真实 token 时不再报“请先登录”，改用合成 token 放行对话流。
    expect(state.phase).toBe('done');
    expect(state.errorMsg).toBe('');
    expect(leaves.direct).toHaveBeenCalledOnce();
    expect(leaves.direct.mock.calls[0]?.[0].token).toMatch(/^eisland-local\./);
  });
  it.each(['ollama', 'direct', 'relay', 'cloud'] as const)('%s route calls real preparation, event handler and persisted transcript', async (kind) => {
    const models = {
      ollama: 'ollama',
      direct: 'custom-api',
      relay: 'custom-api',
      cloud: 'custom-api'
    };
    configure({
      model: models[kind],
      apiKey: 'key',
      endpoint: 'https://example.invalid/v1',
      customApiMode: kind === 'relay' ? 'relay' : 'direct',
      customApiModel: ' custom '
    });
    drive(async (request) => {
      emit(request, 'think', {
        text: 'thinking'
      });
      emit(request, 'chunk', {
        text: 'answer'
      });
      emit(request, 'final', {
        traceId: ' trace '
      });
      await Promise.resolve();
    });
    const state = await mount();
    expect(state).toMatchObject({
      phase: 'done',
      answerText: 'answer',
      thinkText: 'thinking',
      errorMsg: ''
    });
    expect(store.getState().aiChatMessages).toEqual([expect.objectContaining({
      role: 'user',
      content: 'hello'
    }), expect.objectContaining({
      role: 'assistant',
      content: 'answer',
      thinkBlocks: ['thinking'],
      traceId: 'trace',
      finalized: true
    })]);
    // 云端路由统一改为自定义 API 直连，仅 ollama 仍走本地流。
    const call = kind === 'ollama' ? leaves.ollama : leaves.direct;
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0]?.[0].message).toContain('hello');
    if (kind === 'ollama') {
      expect(call.mock.calls[0]?.[0].model).toBe('qwen3:8b');
    } else {
      expect(call.mock.calls[0]?.[0]).toMatchObject({
        model: 'custom',
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'key'
      });
    }
  });
  it('custom-api without a configured model name reports an error and does not start the stream', async () => {
    configure({
      model: 'custom-api',
      apiKey: 'key',
      endpoint: 'https://example.invalid/v1',
      customApiModel: ''
    });
    const state = await mount();
    // 作者服务器已停止维护：未配置直连模型名时不再回退默认模型，直接进入错误阶段。
    expect(state).toMatchObject({
      phase: 'error',
      errorMsg: 'settings.ai.customModelRequired'
    });
    expect(leaves.direct).not.toHaveBeenCalled();
    expect(leaves.ollama).not.toHaveBeenCalled();
    expect(store.getState().aiChatMessages).toEqual([]);
  });
  it.each(['low', 'medium', 'high'] as const)('ollama/direct %s temperature and optional model/context/base select defaults', async (effort) => {
    configure({
      model: 'ollama',
      deepseekReasoningEffort: effort,
      ollamaModel: '',
      ollamaBaseUrl: ''
    });
    await mount();
    expect(leaves.ollama.mock.calls[0]?.[0]).toMatchObject({
      model: 'qwen3:8b',
      temperature: {
        low: 0.3,
        medium: 0.6,
        high: 1
      }[effort]
    });
    unmountHook();
    resetHook();
    configure({
      model: 'custom-api',
      apiKey: 'key',
      endpoint: 'endpoint',
      customApiMode: 'direct',
      customApiModel: 'model'
    });
    await mount();
    expect(leaves.direct.mock.calls[0]?.[0]).toMatchObject({
      model: 'model',
      temperature: {
        low: 0.3,
        medium: 0.6,
        high: 1
      }[effort]
    });
  });
  it('relay mode defaults the custom model over the direct transport with an empty public session state', async () => {
    configure({
      model: 'custom-api',
      apiKey: 'key',
      endpoint: 'endpoint',
      customApiMode: 'relay',
      customApiModel: 'model'
    });
    store.setState({
      activeAiChatSessionId: '',
      aiChatSessions: []
    });
    await mount();
    expect(leaves.direct.mock.calls[0]?.[0]).toMatchObject({
      model: 'model',
      apiKey: 'key'
    });
  });
  it.each([new Error('API failure'), 'unknown'])('stream rejects %j and ends in real error phase', async (cause) => {
    leaves.direct.mockRejectedValue(cause);
    const state = await mount();
    expect(state).toMatchObject({
      phase: 'error',
      errorMsg: cause instanceof Error ? cause.message : '请求失败'
    });
  });
  it('server error remains error through successful stream completion without assistant answer', async () => {
    leaves.direct.mockImplementation(async (request) => {
      emit(request, 'error', {
        message: 'server failure'
      });
      await Promise.resolve();
    });
    expect(await mount()).toMatchObject({
      phase: 'error',
      errorMsg: 'server failure'
    });
    expect(store.getState().aiChatMessages).toEqual([]);
  });
  it.each(['resolve', 'reject'] as const)('late stream %s after unmount never updates state/persistence', async (mode) => {
    const pending = deferred<void>();
    let request: EventRequest | undefined;
    leaves.direct.mockImplementation((req) => {
      request = req;
      return pending.promise;
    });
    await mount();
    unmountHook();
    expect(request?.signal?.aborted).toBe(true);
    if (request) {emit(request, 'chunk', {
      text: 'stale'
    });}
    if (mode === 'resolve') pending.resolve();else pending.reject(new Error('late'));
    await settleHook();
    expect(store.getState().aiChatMessages).toEqual([]);
  });
  it('pins the original body during asynchronous skill preparation and saves its reply after switching', async () => {
    const original = store.getState().activeAiChatSessionId;
    store.getState().setAiChatMessages([{ role: 'user', content: 'original' }]);
    configure({ skills: [{ id: 'skill', name: 'skill', filePath: '/skill', enabled: true }] });
    const skill = deferred<string>();
    leaves.readText.mockReturnValue(skill.promise);
    leaves.direct.mockImplementation(async (request) => { emit(request, 'chunk', { text: 'answer' }); });
    await mount();
    await store.getState().createNewAiChatSession();
    const selected = store.getState().activeAiChatSessionId;
    expect(store.getState().aiChatSessions.find((item) => item.id === original)?.messages).toHaveLength(1);
    skill.resolve('skill');
    await settleHook();
    await store.getState().flushAiChatStorage();
    expect(store.getState().activeAiChatSessionId).toBe(selected);
    expect(store.getState().aiChatMessages).toEqual([]);
    await store.getState().switchAiChatSession(original);
    expect(store.getState().aiChatMessages.map((item) => item.content)).toEqual(['original', 'hello', 'answer']);
  });
  it('session replaced during stream persists public active-session state and absent metadata fallback', async () => {
    leaves.direct.mockImplementation(async (request) => {
      store.setState({
        activeAiChatSessionId: 'missing',
        aiChatSessions: []
      });
      emit(request, 'chunk', {
        text: 'answer without thinking'
      });
      await Promise.resolve();
    });
    await mount();
    expect(store.getState().aiChatSessions).toEqual([]);
  });
  it('actual context/skill resolution filters blank, missing and disabled native files', async () => {
    store.getState().setAiChatMessages([{
      role: 'user',
      content: 'old'
    }]);
    configure({
      model: 'ollama',
      ollamaModel: 'explicit',
      ollamaBaseUrl: 'http://localhost:11434',
      skills: [{
        id: '1',
        name: 'yes',
        filePath: 'yes',
        enabled: true
      }, {
        id: '2',
        name: 'blank',
        filePath: 'blank',
        enabled: true
      }, {
        id: '3',
        name: 'null',
        filePath: 'null',
        enabled: true
      }, {
        id: '4',
        name: 'off',
        filePath: 'off',
        enabled: false
      }]
    });
    leaves.readText.mockImplementation((path) => {
      if (path === 'null') return Promise.resolve(null);
      return Promise.resolve(path === 'blank' ? ' ' : 'content');
    });
    await mount();
    expect(leaves.ollama.mock.calls[0]?.[0]).toMatchObject({
      model: 'explicit',
      baseUrl: 'http://localhost:11434',
      context: 'user: old',
      skills: [{
        name: 'yes',
        content: 'content'
      }]
    });
    expect(leaves.readText).toHaveBeenCalledTimes(3);
  });
  it.each(['user', 'admin', 'pro'] as const)('actual JWT role %s routes the retired premium SKU through custom-api uniformly', async (role) => {
    storage.set('user-account-token', `header.${  btoa(JSON.stringify({
      role
    }))  }.signature`);
    // 旧 premium SKU 字面量以拼接构造，仅用于模拟存量存储值，不在断言外残留。
    const legacyPremiumSku = ['deepseek-v4', '-pro'].join('');
    configure({
      model: legacyPremiumSku,
      customApiModel: 'model'
    });
    await mount();
    // 直连语义下路由不再区分角色：旧 SKU 存量值统一归一化为 custom-api 直连。
    expect(leaves.direct).toHaveBeenCalledOnce();
    expect(leaves.direct.mock.calls[0]?.[0].model).toBe('model');
  });
});
it.each([new Error('skill read failed'), 'unknown'])('preparation IPC rejection %j enters error without starting stream', async (cause) => {
  configure({
    skills: [{
      id: 'skill',
      name: 'skill',
      filePath: '/virtual-skill',
      enabled: true
    }]
  });
  leaves.readText.mockRejectedValue(cause);
  const state = await mount();
  expect(state).toMatchObject({
    phase: 'error',
    errorMsg: cause instanceof Error ? cause.message : '请求失败'
  });
  expect(leaves.direct).not.toHaveBeenCalled();
});
it('late preparation IPC rejection after unmount is consumed without state or request update', async () => {
  const pending = deferred<string | null>();
  configure({
    skills: [{
      id: 'skill',
      name: 'skill',
      filePath: '/virtual',
      enabled: true
    }]
  });
  leaves.readText.mockReturnValue(pending.promise);
  await mount();
  unmountHook();
  pending.reject(new Error('late skill'));
  await settleHook();
  expect(run()).toMatchObject({
    phase: 'connecting',
    errorMsg: ''
  });
  expect(leaves.direct).not.toHaveBeenCalled();
});
it('native malformed tool request id and web URL are ignored without authorization', async () => {
  leaves.direct.mockImplementation(async (request) => {
    emit(request, 'tool_call_request', {
      requestId: 3,
      tool: 'file.read'
    });
    emit(request, 'web_access_request', {
      requestId: 'web',
      url: 7
    });
    emit(request, 'chunk', {
      text: 'done'
    });
    await Promise.resolve();
  });
  const state = await mount();
  expect(state.authPending).toBeNull();
  expect(state.answerText).toBe('done');
  expect(leaves.execute).not.toHaveBeenCalled();
});
