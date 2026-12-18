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
 * @file agentRunnerPreparation.ts
 * @description Agent 运行前路由与上下文准备工具。
 * @author 鸡哥
 */

import useIslandStore from '../../../../store/isLandStore';
import { loadLocationFromStorage } from '../../../../store/utils/storage';
import { buildMihtnelisContext } from '../../../states/maxExpand/components/agent/utils/chatUtils';
import loadAgentMode from './agentMode';

type AiConfig = ReturnType<typeof useIslandStore.getState>['aiConfig'];

interface AgentRouting {
  isOllama: boolean;
  useCustomApi: boolean;
  selectedModel: string;
  selectedProvider: 'ollama' | 'custom' | 'deepseek';
  agentMode: string;
}

interface AgentContextAndSkills {
  activeSessionId: string;
  context: string;
  resolvedSkills: Array<{ name: string; content: string }> | undefined;
}

/**
 * 解析 Agent 运行路由配置。
 * @param aiConfig - 当前 AI 配置。
 * @returns Agent 路由解析结果。
 */
export function resolveAgentRouting(aiConfig: AiConfig): AgentRouting {
  const isOllama = aiConfig.model === 'ollama';
  // 作者服务器已停止维护：非 Ollama 一律按 custom-api 直连处理，旧 SKU 与未知存量值同样归一化为 custom-api。
  const useCustomApi = !isOllama;
  const selectedModel = isOllama ? 'ollama' : (aiConfig.customApiModel?.trim() || 'custom-api');
  const selectedProvider: AgentRouting['selectedProvider'] = isOllama
    ? 'ollama'
    : 'custom';

  return {
    isOllama,
    useCustomApi,
    selectedModel,
    selectedProvider,
    agentMode: loadAgentMode(),
  };
}

/**
 * 构建 Agent 上下文与可用技能列表。
 * @param aiConfig - 当前 AI 配置，包含已启用的技能列表。
 * @returns 会话 ID、历史上下文文本与解析后的技能内容列表。
 */
export async function resolveAgentContextAndSkills(aiConfig: AiConfig): Promise<AgentContextAndSkills> {
  const state = useIslandStore.getState();
  const activeSessionId = state.activeAiChatSessionId || 'island-agent-inline';
  const activeSession = state.aiChatSessions.find((s) => s.id === state.activeAiChatSessionId);
  const sessionMessages = activeSession?.messages ?? [];
  const context = buildMihtnelisContext(sessionMessages);

  const enabledSkills = Array.isArray(aiConfig.skills) ? aiConfig.skills.filter((s) => s.enabled && s.filePath) : [];
  let resolvedSkills: Array<{ name: string; content: string }> | undefined;
  if (enabledSkills.length > 0) {
    const results = await Promise.all(
      enabledSkills.map(async (s) => {
        const content = await window.api.readTextFile(s.filePath);
        return content ? { content, name: s.name } : null;
      }),
    );
    const valid = results.filter((r): r is { name: string; content: string } => r !== null && r.content.trim().length > 0);
    if (valid.length > 0) resolvedSkills = valid;
  }

  return {
    activeSessionId,
    context,
    resolvedSkills,
  };
}

/**
 * 生成带时区偏移的当前时间戳。
 * @returns ISO 8601 格式的本地时间戳（含时区偏移）。
 */
export function buildCurrentTimestamp(): string {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n: number): string => String(Math.abs(n)).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

/**
 * 从本地位置信息构建位置字符串。
 * @returns 由城市、地区、国家拼接的位置描述，无可用位置信息时返回 undefined。
 */
export function buildCurrentLocation(): string | undefined {
  const loc = loadLocationFromStorage();
  if (!loc) return undefined;
  const parts = [loc.city, loc.regionName, loc.country].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : undefined;
}
