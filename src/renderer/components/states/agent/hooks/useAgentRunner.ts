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
 * @file useAgentRunner.ts
 * @description Agent 执行流程编排 Hook。
 * @author 鸡哥
 */

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import useIslandStore from '../../../../store/isLandStore';
import { streamOllamaLocalAgent } from '../../../../api/ai/ollamaLocalAgent';
import { streamCustomDirectAgent } from '../../../../api/ai/customDirectAgent';
import { readLocalToken } from '../../../../utils/userAccount';
import { INLINE_PROMPT_HINT } from '../config/agentContentConfig';
import {
  resolveAgentRouting,
  resolveAgentContextAndSkills,
} from '../utils/agentRunnerPreparation';
import createAgentStreamEventHandler from '../utils/agentRunnerEventHandler';
import type { AiChatMessage } from '../../../../store/types';
import type { AgentPhase } from '../config/agentContentConfig';
import type { AuthPending } from '../types/authPending';

interface UseAgentRunnerOptions {
  agentPrompt: string;
  aiConfig: ReturnType<typeof useIslandStore.getState>['aiConfig'];
  setPhase: React.Dispatch<React.SetStateAction<AgentPhase>>;
  setThinkText: React.Dispatch<React.SetStateAction<string>>;
  setAnswerText: React.Dispatch<React.SetStateAction<string>>;
  setErrorMsg: React.Dispatch<React.SetStateAction<string>>;
  setAuthPending: React.Dispatch<React.SetStateAction<AuthPending | null>>;
  setToolCallInfo: React.Dispatch<React.SetStateAction<{ tool: string; purpose: string } | null>>;
  answerAccRef: React.MutableRefObject<string>;
  thinkAccRef: React.MutableRefObject<string>;
  traceIdRef: React.MutableRefObject<string>;
  tokenRef: React.MutableRefObject<string>;
}

/**
 * 执行 Agent 请求并同步流式事件状态。
 * @param options - Agent 执行流程配置。
 */
export default function useAgentRunner(options: UseAgentRunnerOptions): void {
  const { t } = useTranslation();
  const {
    agentPrompt,
    aiConfig,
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
  } = options;

  useEffect(() => {
    const token = readLocalToken();
    if (!token || !agentPrompt.trim()) {
      setPhase('error');
      setErrorMsg(!token ? '请先登录' : '没有输入内容');
      return;
    }
    tokenRef.current = token;

    const controller = new AbortController();
    let active = true;
    let retainedSessionId = '';

    const run = async (): Promise<void> => {
      setPhase('connecting');
      setThinkText('');
      setAnswerText('');
      setErrorMsg('');
      setAuthPending(null);
      setToolCallInfo(null);
      answerAccRef.current = '';
      thinkAccRef.current = '';
      traceIdRef.current = '';

      try {
        const {
          isOllama,
          selectedModel,
          agentMode,
        } = resolveAgentRouting(aiConfig);

        await useIslandStore.getState().ensureAiChatReady();
        if (!active) return;
        retainedSessionId = useIslandStore.getState().activeAiChatSessionId;
        useIslandStore.getState().retainAiChatSession(retainedSessionId, true);
        const {
          activeSessionId,
          context,
          resolvedSkills,
        } = await resolveAgentContextAndSkills(aiConfig);

        if (!active) return;
        const message = `${INLINE_PROMPT_HINT}\n\n${agentPrompt.trim()}`;

        const handleEvent = createAgentStreamEventHandler({
          isOllama,
          token,
          setPhase,
          setThinkText,
          setAnswerText,
          setErrorMsg,
          setAuthPending,
          setToolCallInfo,
          answerAccRef,
          thinkAccRef,
          traceIdRef,
          isActive: () => active,
          workspaces: aiConfig.workspaces,
        });

        if (isOllama) {
          const ollamaModelName = aiConfig.ollamaModel || 'qwen3:8b';
          const ollamaTemperature = aiConfig.deepseekReasoningEffort === 'low' ? 0.3 : aiConfig.deepseekReasoningEffort === 'high' ? 1.0 : 0.6;
          await streamOllamaLocalAgent({
            message,
            agentMode,
            token: token || '',
            model: ollamaModelName,
            context: context || undefined,
            workspaces: aiConfig.workspaces,
            skills: resolvedSkills,
            baseUrl: aiConfig.ollamaBaseUrl || undefined,
            temperature: ollamaTemperature,
            signal: controller.signal,
            onEvent: handleEvent,
          });
        } else {
          // 作者服务器已停止维护：云端对话统一改为用户自定义 API 直连，未配置模型名时直接报错。
          const directModelName = aiConfig.customApiModel?.trim();
          if (!directModelName) {
            setPhase('error');
            setErrorMsg(t('settings.ai.customModelRequired', { defaultValue: '请先在「设置 → AI配置」中选择要使用的模型。' }));
            return;
          }
          const directTemperature = aiConfig.deepseekReasoningEffort === 'low' ? 0.3 : aiConfig.deepseekReasoningEffort === 'high' ? 1.0 : 0.6;
          await streamCustomDirectAgent({
            message,
            agentMode,
            token: token || '',
            model: directModelName,
            context: context || undefined,
            workspaces: aiConfig.workspaces,
            skills: resolvedSkills,
            snapshotMode: true,
            baseUrl: aiConfig.endpoint,
            apiKey: aiConfig.apiKey,
            temperature: directTemperature,
            signal: controller.signal,
            onEvent: handleEvent,
          });
        }

        if (active) {
          setPhase((prev) => (prev === 'error' ? prev : 'done'));
          const finalAnswer = answerAccRef.current.trim();
          if (finalAnswer) {
            const store = useIslandStore.getState();
            const sid = activeSessionId;
            const session = store.aiChatSessions.find((s) => s.id === sid);
            const prev = session?.messages ?? [];
            const userMsg: AiChatMessage = { role: 'user', content: agentPrompt.trim() };
            const assistantMsg: AiChatMessage = {
              role: 'assistant',
              content: finalAnswer,
              model: selectedModel,
              finalized: true,
              traceId: traceIdRef.current || undefined,
              ...(thinkAccRef.current ? { thinkBlocks: [thinkAccRef.current] } : {}),
            };
            store.setAiChatSessionMessages(sid, [...prev, userMsg, assistantMsg]);
          }
        }
      } catch (err: unknown) {
        if (!active) return;
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : '请求失败';
        setPhase('error');
        setErrorMsg(msg);
      } finally {
        if (retainedSessionId) {
          useIslandStore.getState().retainAiChatSession(retainedSessionId, false);
          retainedSessionId = '';
        }
      }
    };

    void run();

    return () => {
      active = false;
      controller.abort();
      if (retainedSessionId) {
        useIslandStore.getState().retainAiChatSession(retainedSessionId, false);
        retainedSessionId = '';
      }
    };
  }, [
    agentPrompt,
    aiConfig.apiKey,
    aiConfig.customApiModel,
    aiConfig.deepseekReasoningEffort,
    aiConfig.endpoint,
    aiConfig.model,
    aiConfig.ollamaBaseUrl,
    aiConfig.ollamaModel,
    aiConfig.skills,
    aiConfig.workspaces,
    answerAccRef,
    setAnswerText,
    setAuthPending,
    setErrorMsg,
    setPhase,
    setThinkText,
    setToolCallInfo,
    t,
    thinkAccRef,
    tokenRef,
    traceIdRef,
  ]);
}
