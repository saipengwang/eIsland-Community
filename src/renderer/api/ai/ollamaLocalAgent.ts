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
 * @file ollamaLocalAgent.ts
 * @description Ollama 本地直连 Agent 渲染进程客户端，封装 prompt 获取 + IPC 编排 + 事件桥接。
 * @author 鸡哥
 */

import { fetchAgentPrompt } from './mihtnelisAgentStream';
import type { MihtnelisAgentStreamEventType } from './types/mihtnelisAgentStreamEvent';
import type { OllamaLocalAgentRequest } from './types/ollamaLocalAgentRequest';

export type { OllamaLocalAgentRequest };

let cachedSystemPrompt: string | null = null;
let cachedPromptKey = '';

/**
 * 解析 token 中的角色；本地解锁修改：token 可解码即视为 Pro。
 * @param token - JWT 格式的用户令牌，允许带 bearer 前缀。
 * @returns 解析出的角色名（本地模式固定返回 'pro'），无法解析时返回 null。
 */
function getRoleFromToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const rawToken = token.trim().replace(/^bearer\s+/i, '');
  const parts = rawToken.split('.');
  if (parts.length < 2) return null;
  try {
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = payload.padEnd(Math.ceil(payload.length / 4) * 4, '=');
    JSON.parse(atob(padded)) as { role?: unknown };
    return 'pro';
  } catch {
    return null;
  }
}

function isProToken(token: string | null | undefined): boolean {
  const role = getRoleFromToken(token);
  return role === 'pro';
}

function buildPromptCacheKey(
  agentMode: string,
  snapshotMode: boolean,
  workspaces: string[],
  skillNames: string[],
): string {
  return `${agentMode}|${snapshotMode}|${workspaces.sort().join(',')}|${skillNames.sort().join(',')}`;
}

/**
 * 从服务端获取系统提示词（带缓存）。
 * @param request - 本地 Agent 请求，提供 token、模式、工作区与技能等提示词上下文。
 * @returns 系统提示词文本；服务器返回空提示词时抛错。
 */
async function resolveSystemPrompt(request: OllamaLocalAgentRequest): Promise<string> {
  const agentMode = request.agentMode || 'mihtnelis';
  const snapshotMode = request.snapshotMode === true;
  const workspaces = Array.isArray(request.workspaces) ? request.workspaces : [];
  const skillNames = Array.isArray(request.skills) ? request.skills.map((s) => s.name) : [];
  const key = buildPromptCacheKey(agentMode, snapshotMode, workspaces, skillNames);

  if (cachedSystemPrompt && cachedPromptKey === key) {
    return cachedSystemPrompt;
  }

  const resp = await fetchAgentPrompt({
    agentMode,
    snapshotMode,
    token: request.token,
    localMode: true,
    workspaces: workspaces.length > 0 ? workspaces : undefined,
    skills: Array.isArray(request.skills) && request.skills.length > 0 ? request.skills : undefined,
  });

  if (typeof resp.systemPrompt !== 'string' || !resp.systemPrompt.trim()) {
    throw new Error('服务器返回的提示词为空');
  }
  cachedSystemPrompt = resp.systemPrompt;
  cachedPromptKey = key;
  return resp.systemPrompt;
}

/** 清除缓存的系统提示词（设置变更时调用）。 */
export function clearOllamaPromptCache(): void {
  cachedSystemPrompt = null;
  cachedPromptKey = '';
}

/** 服务器不可用时的本地兜底系统提示词（作者提示词服务停止维护后保证本地 Agent 仍可运行）。 */
export const FALLBACK_SYSTEM_PROMPT = [
  '你是 eIsland 桌面助手的本地 Agent。',
  '请用与用户消息相同的语言回答，回答保持简洁、直接、可执行。',
  '涉及系统操作、文件、媒体或设置时，先确认意图再给出具体步骤；无法完成的请求要明确说明原因。',
].join('\n');

/**
 * 检测本地 Ollama 服务是否可用。
 * @param baseUrl - 可选的 Ollama 服务地址，缺省时使用默认地址。
 * @returns 服务可用返回 true，否则返回 false。
 */
export async function isOllamaAvailable(baseUrl?: string): Promise<boolean> {
  try {
    return await window.api.ollamaPing(baseUrl);
  } catch {
    return false;
  }
}

/**
 * 获取 Ollama 本地可用模型列表。
 * @param baseUrl - 可选的 Ollama 服务地址，缺省时使用默认地址。
 * @returns 模型名称列表；获取失败时返回空数组。
 */
export async function getOllamaModels(baseUrl?: string): Promise<string[]> {
  try {
    return await window.api.ollamaModels(baseUrl);
  } catch {
    return [];
  }
}

/**
 * 自动探测本地 Ollama 服务运行的端口（baseUrl）。
 * @returns 找到时返回完整 baseUrl，否则返回 null。
 */
export async function detectOllamaBaseUrl(): Promise<string | null> {
  try {
    return await window.api.ollamaDetectBaseUrl();
  } catch {
    return null;
  }
}

/**
 * 启动 Ollama 本地直连 Agent 会话。
 * 事件通过 onEvent 回调推送，格式与 MihtnelisAgentStreamEvent 兼容。
 * @param request - 本地 Agent 请求，包含 token、模型、消息、上下文、事件回调与中止信号。
 */
export async function streamOllamaLocalAgent(request: OllamaLocalAgentRequest): Promise<void> {
  const token = request.token?.trim();
  if (!token) {
    throw new Error('未登录，无法启动本地 Agent');
  }
  if (!isProToken(token)) {
    throw new Error('本地模型仅 Pro 用户可用');
  }
  const message = request.message?.trim();
  if (!message) {
    throw new Error('message 不能为空');
  }

  // 1. 获取系统提示词；服务器不可用时回退本地兜底提示词，保证本地 Agent 可用
  let systemPrompt: string;
  try {
    systemPrompt = await resolveSystemPrompt(request);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.warn(`[OllamaAgent] 获取服务器提示词失败，使用本地兜底提示词: ${errMsg}`);
    systemPrompt = FALLBACK_SYSTEM_PROMPT;
  }

  // 2. 生成会话 ID
  const sessionId = `ollama-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  // 3. 创建完成 Promise —— 在 final / error 事件到达时 resolve
  let resolveCompletion!: () => void;
  const completionPromise = new Promise<void>((resolve) => {
    resolveCompletion = resolve;
  });

  // 4. 注册事件监听
  const unsubscribe = window.api.onOllamaChatEvent(sessionId, (event) => {
    const type = event.type as MihtnelisAgentStreamEventType;
    const {payload} = event;

    // 将 orchestrator 事件映射为 MihtnelisAgentStreamEvent 格式
    if (type === 'chunk') {
      request.onEvent?.({ type: 'chunk', payload: { text: payload.text } });
      return;
    }
    if (type === 'tool_call_request') {
      request.onEvent?.({ payload, type: 'tool_call_request' });
      return;
    }
    if (type === 'tool_call_result') {
      request.onEvent?.({ payload, type: 'tool_call_result' });
      return;
    }
    if (type === 'think') {
      request.onEvent?.({ payload, type: 'think' });
      return;
    }
    if ((type as string) === 'stream_rollback') {
      request.onEvent?.({ payload, type: 'stream_rollback' as MihtnelisAgentStreamEventType });
      return;
    }
    if (type === 'meta') {
      request.onEvent?.({
        type: 'meta',
        payload: { ...payload, thinkingEnabled: Boolean(payload.thinkingEnabled) },
      });
      return;
    }
    if (type === 'final') {
      request.onEvent?.({ payload, type: 'final' });
      unsubscribe();
      resolveCompletion();
      return;
    }
    if (type === 'error') {
      request.onEvent?.({ payload, type: 'error' });
      unsubscribe();
      resolveCompletion();
      return;
    }

    // 透传其他事件
    request.onEvent?.({ type, payload });
  });

  // 5. 处理中止
  if (request.signal) {
    request.signal.addEventListener(
      'abort',
      () => {
        void window.api.ollamaChatAbort(sessionId).catch(() => undefined);
        unsubscribe();
        resolveCompletion();
      },
      { once: true },
    );
  }

  // 6. 启动编排
  try {
    await window.api.ollamaChatStart(sessionId, {
      token,
      systemPrompt,
      model: request.model,
      userMessage: message,
      context: request.context,
      baseUrl: request.baseUrl,
      temperature: request.temperature,
    });
  } catch (err) {
    unsubscribe();
    const errMsg = err instanceof Error ? err.message : String(err);
    request.onEvent?.({
      type: 'error',
      payload: { code: 'IPC_START_FAILED', message: `启动本地 Agent 失败: ${errMsg}` },
    });
    resolveCompletion();
    return;
  }

  // 7. 等待编排完成（final / error / abort）
  await completionPromise;
}
