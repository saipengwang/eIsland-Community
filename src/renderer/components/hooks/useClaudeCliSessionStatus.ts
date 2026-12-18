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
 * @file useClaudeCliSessionStatus.ts
 * @description 订阅 Claude Code 与 Codex CLI 状态，检测新会话并追踪活跃状态。
 * @author 鸡哥
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { playNotificationSoundOnce } from '../../utils/audio/notificationSound';
import { readEffectiveAudioVolume } from '../../utils/audio/volume';
import useIslandStore from '../../store/isLandStore';
import { ISLAND_RELEVANCE } from '../../store/slices/islandArbiter';
import { AgentIcon } from '../../utils/SvgIcon';
import type { CliProvider } from '../../store/types';

interface CliStatusSnapshot {
  enabled?: boolean;
  revision?: number;
  sessions: Array<{ id: string; phase: string; pendingPermission?: { id: string } | null }>;
  events?: Array<{ id: string; eventName?: string }>;
}

interface ProviderTracker {
  initialized: boolean;
  revision?: number;
  sessionIds: Set<string>;
  activeIds: Set<string>;
  topEventId: string | null;
  permissionIds: Set<string>;
}

const createProviderTracker = (): ProviderTracker => ({
  initialized: false,
  sessionIds: new Set(),
  activeIds: new Set(),
  topEventId: null,
  permissionIds: new Set(),
});

/** 各 CLI 提供方在上岛通知中的标题、正文简称与图标。 */
const providerMeta: Record<CliProvider, { title: string; bodyName: string; icon: string }> = {
  claude: { title: 'Claude Code', bodyName: 'Claude Code', icon: AgentIcon.CLAUDE_KB },
  codex: { title: 'Codex', bodyName: 'Codex', icon: AgentIcon.CODEX },
  trae: { title: 'Trae', bodyName: 'Trae', icon: AgentIcon.TRAE },
  dsh: { title: 'DeepSeek Harness', bodyName: 'DeepSeek', icon: AgentIcon.DEEPSEEK },
  qoder: { title: 'Qoder', bodyName: 'Qoder', icon: AgentIcon.QODER },
};

/** 读取效果音量；读取失败时回退到默认音量 1。
 * @returns 效果音量（0-1）。
 */
async function readEffectVolume(): Promise<number> {
  try {
    const volume = await readEffectiveAudioVolume('effect');
    return volume;
  } catch {
    return 1;
  }
}

/** 播放 Agent 触发提示音（音量跟随效果音量设置，失败时回退资源路径重试）。 */
async function playAgentTriggerSound(): Promise<void> {
  const targetVolume = await readEffectVolume();
  const triggerSound = new Audio('../audio/AGENT.wav');
  triggerSound.volume = targetVolume;
  try {
    await triggerSound.play();
  } catch {
    triggerSound.src = './public/audio/AGENT.wav';
    triggerSound.volume = targetVolume;
    try {
      await triggerSound.play();
    } catch {
      // 自动播放被拦截时忽略提示音
    }
  }
}

/**
 * 以 ref 形式追踪 Claude Code、Codex 与 Trae 是否存在活跃会话（ref 供事件回调同步读取，
 * activeCliProvider 为响应式版本供渲染层使用）。
 * @returns hasActiveSessionRef 与当前活跃 provider（无活跃会话时为 null）。
 */
export default function useClaudeCliSessionStatus(): {
  hasActiveSessionRef: React.MutableRefObject<boolean>;
  activeByProviderRef: React.MutableRefObject<Record<CliProvider, boolean>>;
  activeCliProvider: CliProvider | null;
} {
  const { t } = useTranslation();
  const hasActiveSessionRef = useRef(false);
  const activeByProviderRef = useRef<Record<CliProvider, boolean>>({ claude: false, codex: false, trae: false, dsh: false, qoder: false });
  const [activeCliProvider, setActiveCliProvider] = useState<CliProvider | null>(null);
  const trackersRef = useRef<Record<CliProvider, ProviderTracker>>({
    claude: createProviderTracker(),
    codex: createProviderTracker(),
    trae: createProviderTracker(),
    dsh: createProviderTracker(),
    qoder: createProviderTracker(),
  });

  const syncActiveCliProvider = useCallback((): void => {
    const entries = Object.entries(activeByProviderRef.current) as Array<[CliProvider, boolean]>;
    setActiveCliProvider(entries.find(([, active]) => active)?.[0] ?? null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    // DSH 回合结束会立刻落 Stop（会话回到 idle），用防抖避免回合间隙的收起/拉起闪烁；
    // 按提供方分别记录定时器，避免 DSH 与 Qoder 的快照互相覆盖。
    const collapseTimers: Partial<Record<CliProvider, ReturnType<typeof setTimeout>>> = {};

    const applySnapshot = (provider: CliProvider, snapshot: CliStatusSnapshot | null | undefined): void => {
      if (cancelled || !snapshot) return;
      const tracker = trackersRef.current[provider];
      if (snapshot.revision !== undefined && tracker.revision !== undefined && snapshot.revision <= tracker.revision) return;
      tracker.revision = snapshot.revision;
      // 仅 running/waiting_permission 视为活跃，与灵动岛收起判定一致（Stop 结束信号产生 idle phase）
      const activeSessions = snapshot.sessions.filter(
        (session) => session.phase === 'running' || session.phase === 'waiting_permission',
      );
      const sessionIds = new Set(snapshot.sessions.map((session) => session.id));
      const activeIds = new Set(activeSessions.map((session) => session.id));
      activeByProviderRef.current[provider] = snapshot.enabled !== false && activeSessions.length > 0;
      // 同步到 store：通知卡超时回落需要判断该提供方是否仍有活跃会话。
      useIslandStore.getState().setCliActive(provider, activeByProviderRef.current[provider]);
      hasActiveSessionRef.current = Object.values(activeByProviderRef.current).some(Boolean);
      if (!hasActiveSessionRef.current) {
        // 会话不活跃时断言关闭原生边缘光效：不依赖活跃→不活跃的转换边沿，
        // 挂载基线、HMR 重挂载或任何错过的结束信号都会收敛到光效关闭（Rust 端对不存在的窗口安全跳过）。
        // eslint-disable-next-line @typescript-eslint/no-floating-promises -- 原生光效关闭无需等待。
        void window.api?.cliGlowHide?.();
      }
      syncActiveCliProvider();

      const pendingIds = new Set<string>(
        snapshot.sessions
          .filter((session) => session.phase === 'waiting_permission' && session.pendingPermission?.id)
          .map((session) => session.pendingPermission!.id),
      );
      const topEvent = snapshot.events?.[0];
      const topEventId = topEvent?.id ?? null;
      const isSessionStartEvent = /^sessionstart$/i.test(topEvent?.eventName ?? '');
      const hasNewSessionId = activeSessions.some(({ id }) => !tracker.sessionIds.has(id));
      // DSH / Qoder 没有会话标题与消息事件，且可能继续旧会话或快速进入活跃，
      // 仅靠「新活跃会话」会漏掉活动，因此补充「新会话出现」与「会话进入活跃」两种触发信号。
      const hasDirectActivity = (provider === 'dsh' || provider === 'qoder') && snapshot.sessions.some(({ id }) =>
        !tracker.sessionIds.has(id) || (activeIds.has(id) && !tracker.activeIds.has(id)),
      );

      // 统一仲裁：活跃会话提交候选（待审批评分更高），不活跃则撤回。
      // 视图判定必须在提交前捕获，避免仲裁刚驱动的 CLI 态被误判为「用户正在看 CLI 视图」。
      const storeBefore = useIslandStore.getState();
      const launcherVisibleBefore = storeBefore.maxExpandAppModeEnabled && storeBefore.maxExpandLauncherVisible;
      const inCliViewBefore = storeBefore.state === 'cli'
        || (storeBefore.state === 'maxExpand' && !launcherVisibleBefore && storeBefore.maxExpandTab === 'cli');
      const wasShowingProviderCli = storeBefore.state === 'cli' && storeBefore.cliProvider === provider;
      if (activeByProviderRef.current[provider]) {
        storeBefore.submitIslandActivity({
          provider,
          id: `cli:${provider}`,
          kind: 'cli',
          relevanceScore: pendingIds.size > 0 ? ISLAND_RELEVANCE.cliWaitingPermission : ISLAND_RELEVANCE.cliRunning,
        // 挂载基线只登记候选不驱动岛面，避免把「仲裁自动上岛」误判为用户正在查看 CLI 视图而吞掉新会话通知。
        }, { drive: tracker.initialized });
      } else if (provider !== 'dsh' && provider !== 'qoder') {
        // DSH / Qoder 的撤回走下方 5s 防抖，避免回合间隙闪烁；其余提供方立即撤回。
        storeBefore.retractIslandActivity(`cli:${provider}`);
      }

      if (tracker.initialized && snapshot.enabled !== false) {
        [...pendingIds].some((id) => {
          if (tracker.permissionIds.has(id)) return false;
          playNotificationSoundOnce();
          // 仲裁通常已驱动上岛；仅当从 maxExpand 非 CLI 视图等未被仲裁驱动的场景才补充切换。
          // 用户硬固定/软 pin 了其他提供方时不抢占，尊重用户锁定。
          const store = useIslandStore.getState();
          const softPinId = store.islandSoftPin && store.islandSoftPin.until > Date.now() ? store.islandSoftPin.id : null;
          const lockedId = store.islandPinnedId ?? softPinId;
          if (!inCliViewBefore && (store.state !== 'cli' || store.cliProvider !== provider) && (!lockedId || lockedId === `cli:${provider}`)) {
            if (store.cliProvider !== provider) store.setCliProvider(provider);
            store.setCli();
          }
          return true;
        });

        const hasNewSessionStart = Boolean(topEventId && topEventId !== tracker.topEventId && isSessionStartEvent);
        if (provider === 'dsh' || provider === 'qoder') {
          // DSH / Qoder 会话活动由仲裁直接上岛；仅在仲裁确实把岛切到本提供方时播放触发音。
          if (hasDirectActivity) {
            const store = useIslandStore.getState();
            if (store.state === 'cli' && store.cliProvider === provider && !wasShowingProviderCli) {
              // eslint-disable-next-line @typescript-eslint/no-floating-promises -- 提示音播放无需等待。
              void playAgentTriggerSound();
            }
          }
        } else if (hasNewSessionId || hasNewSessionStart) {
          const store = useIslandStore.getState();
          if (!inCliViewBefore) {
            // eslint-disable-next-line @typescript-eslint/no-floating-promises -- 提示音播放与原生光效无需等待。
            void playAgentTriggerSound();
            // eslint-disable-next-line @typescript-eslint/no-floating-promises -- 原生光效展示无需等待。
            void window.api?.cliGlowShow?.();
            const meta = providerMeta[provider];
            store.setNotification({
              title: meta.title,
              body: t('notification.cliSessionDetected.body', {
                provider: meta.bodyName,
              }),
              icon: meta.icon,
              type: 'cli-session-detected',
              cliProvider: provider,
            });
          }
        }
      }

      // DSH / Qoder 会话活动结束（全部回到 idle）后自动收起面板，恢复灵动岛原状；
      // 防抖等待下一轮活动，避免回合间隙闪烁。
      if ((provider === 'dsh' || provider === 'qoder') && tracker.initialized) {
        const collapseTimer = collapseTimers[provider];
        if (activeSessions.length > 0) {
          if (collapseTimer) {
            clearTimeout(collapseTimer);
            delete collapseTimers[provider];
          }
        } else if (!collapseTimer) {
          collapseTimers[provider] = setTimeout(() => {
            delete collapseTimers[provider];
            useIslandStore.getState().retractIslandActivity(`cli:${provider}`);
          }, 5000);
        }
      }

      tracker.initialized = true;
      tracker.sessionIds = sessionIds;
      tracker.activeIds = activeIds;
      tracker.permissionIds = pendingIds;
      tracker.topEventId = topEventId;
    };

    const applyClaudeSnapshot = (snapshot: CliStatusSnapshot | null | undefined): void => applySnapshot('claude', snapshot);
    const applyCodexSnapshot = (snapshot: CliStatusSnapshot | null | undefined): void => applySnapshot('codex', snapshot);
    const applyTraeSnapshot = (snapshot: CliStatusSnapshot | null | undefined): void => applySnapshot('trae', snapshot);
    const applyDshSnapshot = (snapshot: CliStatusSnapshot | null | undefined): void => applySnapshot('dsh', snapshot);
    const applyQoderSnapshot = (snapshot: CliStatusSnapshot | null | undefined): void => applySnapshot('qoder', snapshot);

    /** 挂载时主动拉取一次初始快照，失败时等待后续推送。
     * @param getSnapshot - 读取提供方完整快照的原生方法。
     * @param apply - 将快照交给对应提供方的处理器。
     * @returns 拉取完成后结束的 Promise。
     */
    const loadSnapshot = async (
      getSnapshot: (() => Promise<CliStatusSnapshot>) | undefined,
      apply: (snapshot: CliStatusSnapshot | null | undefined) => void,
    ): Promise<void> => {
      try {
        apply(await getSnapshot?.());
      } catch {
        // 初始读取失败时忽略
      }
    };

    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- 初始快照后台拉取，失败由 loadSnapshot 内部兜底。
    void Promise.all([
      loadSnapshot(window.api?.claudeCodeStatusGet, applyClaudeSnapshot),
      loadSnapshot(window.api?.codexStatusGet, applyCodexSnapshot),
      loadSnapshot(window.api?.traeStatusGet, applyTraeSnapshot),
      loadSnapshot(window.api?.dshStatusGet, applyDshSnapshot),
      loadSnapshot(window.api?.qoderStatusGet, applyQoderSnapshot),
    ]);
    const unsubscribeClaude = window.api?.onClaudeCodeStatusUpdated?.(applyClaudeSnapshot);
    const unsubscribeCodex = window.api?.onCodexStatusUpdated?.(applyCodexSnapshot);
    const unsubscribeTrae = window.api?.onTraeStatusUpdated?.(applyTraeSnapshot);
    const unsubscribeDsh = window.api?.onDshStatusUpdated?.(applyDshSnapshot);
    const unsubscribeQoder = window.api?.onQoderStatusUpdated?.(applyQoderSnapshot);

    return () => {
      cancelled = true;
      Object.values(collapseTimers).forEach((timer) => clearTimeout(timer));
      unsubscribeClaude?.();
      unsubscribeCodex?.();
      unsubscribeTrae?.();
      unsubscribeDsh?.();
      unsubscribeQoder?.();
    };
  }, [t]);

  return { hasActiveSessionRef, activeByProviderRef, activeCliProvider };
}
