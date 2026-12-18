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
 * @file islandSlice.ts
 * @description 灵动岛 UI 状态相关逻辑
 * @author 鸡哥
 */

import { emptyNotification } from '../constants/defaults';
import { getIslandMorphDuration } from '../constants/islandTransition';
import { playNotificationSoundOnce } from '../../utils/audio/notificationSound';
import { beginIslandWindowTransition } from '../../utils/islandWindowTransition';
import { resolveIslandTarget } from './islandArbiter';
import { enqueueNotification, mergeNotificationData, purgeExpiredNotifications, sortNotificationQueue } from './notificationQueue';
import type { StateCreator } from 'zustand';
import type { IslandActivity } from './islandArbiter';
import type { IslandSlice, IslandState, NotificationData } from '../types';

function isStandaloneRenderer(): boolean {
  try {
    const pathname = window.location?.pathname ?? '';
    return pathname.includes('DynamicIslandStandalone.html');
  } catch {
    return false;
  }
}

/** 允许仲裁驱动岛面的状态；expanded/maxExpand 等交互页不被抢占。 */
const ARBITRATION_DRIVABLE_STATES = new Set<IslandState>(['idle', 'cli', 'video', 'lyrics', 'lyricsTranslation', 'notification']);

/** 软 pin 保护时长（毫秒）：手动切换/点按角标后短时间内不被评分仲裁抢占 */
export const ISLAND_SOFT_PIN_MS = 30_000;

/** 软 pin 记录：目标活动 id 与保护截止时间戳 */
export interface IslandSoftPin {
  id: string;
  until: number;
}

/**
 * 计算生效的主活动覆盖：硬 pin 优先，其次未过期的软 pin，最后回落到手动覆盖。
 * pin 目标必须仍在候选集中才生效，活动撤回后自动失效。
 * @param pinnedId - 用户硬固定的活动 id，无固定时为 null。
 * @param softPin - 软 pin 记录，无软 pin 时为 null。
 * @param activities - 参与仲裁的活动候选集。
 * @param overrideId - 手动覆盖的主活动 id。
 * @param now - 当前时间戳（毫秒）。
 * @returns 生效的覆盖 id，无覆盖时为 null。
 */
function resolveEffectiveOverride(
  pinnedId: string | null,
  softPin: IslandSoftPin | null,
  activities: readonly IslandActivity[],
  overrideId: string | null,
  now: number,
): string | null {
  if (pinnedId && activities.some((activity) => activity.id === pinnedId)) return pinnedId;
  if (softPin && softPin.until > now && activities.some((activity) => activity.id === softPin.id)) return softPin.id;
  return overrideId;
}

/**
 * 判断仲裁胜者是否正是当前岛面展示的活动。
 * @param prev - 当前岛切片状态。
 * @param primary - 仲裁胜者活动。
 * @returns 胜者与当前展示活动一致时为 true。
 */
function matchesDisplayedActivity(prev: IslandSlice, primary: IslandActivity): boolean {
  switch (prev.state) {
    case 'cli': return primary.kind === 'cli' && primary.provider === prev.cliProvider;
    case 'video': return primary.kind === 'video';
    case 'lyrics':
    case 'lyricsTranslation': return primary.kind === 'music';
    default: return false;
  }
}

/**
 * 决定本次仲裁是否需要驱动岛面切换。
 * @param prev - 当前岛切片状态。
 * @param prevPrimary - 变化前的仲裁胜者。
 * @param primary - 新的仲裁胜者，无候选时为 null。
 * @param force - 用户主动切换时为 true，无条件驱动。
 * @returns 需要驱动岛面时为 true。
 */
function shouldDriveIsland(
  prev: IslandSlice,
  prevPrimary: IslandActivity | null,
  primary: IslandActivity | null,
  force: boolean,
): boolean {
  if (force) return true;
  if (!ARBITRATION_DRIVABLE_STATES.has(prev.state)) return false;
  // 空闲态允许上岛，但用户主动关闭过的同一活动不再自动重拉。
  if (prev.state === 'idle') return Boolean(primary) && primary?.id !== prev.islandDismissedId;
  // 通知卡展示期间仅胜者变化才驱动，避免快照重复提交打断通知 TTL。
  if (prev.state === 'notification') return primary?.id !== prevPrimary?.id;
  if (!primary) return true;
  return !matchesDisplayedActivity(prev, primary);
}

/**
 * 按仲裁胜者驱动岛面：CLI/视频/音乐分别进入对应状态，无胜者回到空闲。
 * @param get - 读取最新岛切片状态的函数。
 * @param primary - 仲裁胜者活动，无候选时为 null。
 */
function driveIslandPrimary(get: () => IslandSlice, primary: IslandActivity | null): void {
  const store = get();
  if (!primary) {
    store.setIdle(true);
    return;
  }
  if (primary.kind === 'cli') {
    if (primary.provider && store.cliProvider !== primary.provider) store.setCliProvider(primary.provider);
    store.setCli();
  } else if (primary.kind === 'video') {
    store.setVideo();
  } else {
    store.setLyrics();
  }
}

/**
 * 统一仲裁落地：更新注册表/角标/手动覆盖，按需通知原生层角标数量并驱动岛面。
 * 注册表、角标与覆盖均未变化且无需驱动时跳过 set，避免多余重渲染。
 * @param set - zustand 状态写入函数。
 * @param get - 读取最新岛切片状态的函数。
 * @param nextActivities - 新的活动注册表。
 * @param overrideId - 手动覆盖的主活动 id，无覆盖时为 null。
 * @param force - 用户主动切换时为 true。
 * @param allowDrive - 是否允许驱动岛面（交互页内仅更新数据）。
 */
function applyArbitration(
  set: (updater: (prev: IslandSlice) => Partial<IslandSlice>) => void,
  get: () => IslandSlice,
  nextActivities: IslandActivity[],
  overrideId: string | null,
  force = false,
  allowDrive = true,
): void {
  const prev = get();
  const now = Date.now();
  const prevEffective = resolveEffectiveOverride(prev.islandPinnedId, prev.islandSoftPin, prev.islandActivities, prev.islandPrimaryOverrideId, now);
  const nextEffective = resolveEffectiveOverride(prev.islandPinnedId, prev.islandSoftPin, nextActivities, overrideId, now);
  const prevPrimary = resolveIslandTarget(prev.islandActivities, prevEffective).primary;
  const nextTarget = resolveIslandTarget(nextActivities, nextEffective);
  const prevDetachedIds = prev.detachedIslandActivities.map((activity) => activity.id).join('|');
  const nextDetachedIds = nextTarget.detached.map((activity) => activity.id).join('|');
  if (prevDetachedIds !== nextDetachedIds) {
    window.api?.setIslandDetachedCount?.(nextTarget.detached.length);
  }
  const registryUnchanged = prev.islandActivities.length === nextActivities.length
    && prev.islandActivities.every((activity, index) => {
      const next = nextActivities[index];
      return activity.id === next.id
        && activity.kind === next.kind
        && activity.provider === next.provider
        && activity.relevanceScore === next.relevanceScore
        && activity.startedAt === next.startedAt;
    });
  const drive = allowDrive && shouldDriveIsland(prev, prevPrimary, nextTarget.primary, force);
  if (registryUnchanged && prevDetachedIds === nextDetachedIds && prev.islandPrimaryOverrideId === overrideId && !drive) return;
  set(() => ({
    islandActivities: nextActivities,
    detachedIslandActivities: nextTarget.detached,
    islandPrimaryOverrideId: overrideId,
  }));
  if (drive) driveIslandPrimary(get, nextTarget.primary);
}

/**
 * 立即展示一条通知：展开通知窗口、按需播放提示音并写入通知态。
 * @param set - zustand 状态写入函数。
 * @param get - 读取最新岛切片状态的函数。
 * @param data - 要展示的通知数据。
 */
function showNotification(
  set: (updater: (prev: IslandSlice) => Partial<IslandSlice>) => void,
  get: () => IslandSlice,
  data: NotificationData,
): void {
  const prev = get();
  beginIslandWindowTransition(prev.state, 'notification');
  window.api?.expandWindowNotification(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
  if (data.type !== 'cli-session-detected') playNotificationSoundOnce();
  set(() => ({ state: 'notification' as const, notification: data, authReturnState: null }));
}

function readCliProvider(): 'claude' | 'codex' | 'trae' | 'dsh' | 'qoder' {
  try {
    const value = window.localStorage.getItem('eisland-cli-provider');
    return value === 'codex' || value === 'trae' || value === 'dsh' || value === 'qoder' ? value : 'claude';
  } catch {
    return 'claude';
  }
}

/**
 * 创建灵动岛 UI 状态切片：管理岛形态状态、各面板 Tab、通知内容、动画与形状设置等。
 * @param set - zustand 的状态更新函数
 * @param get - zustand 的状态读取函数
 * @returns 灵动岛 UI 切片的初始状态与操作方法
 */
const createIslandSlice: StateCreator<
  IslandSlice,
  [],
  [],
  IslandSlice
> = (set, get) => ({
  state: 'idle',
  authReturnState: null,
  hoverReturnLyrics: false,
  uiStateLocked: false,
  paymentContext: { type: 'pro' },
  setPasswordContext: { tempToken: '', suggestedUsername: '', email: '' },
  musicProviderLogin: 'qishui',
  hoverTab: 'time',
  expandTab: 'overview',
  maxExpandTab: 'todo',
  maxExpandAppModeEnabled: false,
  maxExpandLauncherVisible: true,
  cliProvider: readCliProvider(),
  cliActiveByProvider: {},
  islandActivities: [],
  detachedIslandActivities: [],
  islandPrimaryOverrideId: null,
  islandDismissedId: null,
  islandPinnedId: null,
  islandSoftPin: null,
  notification: emptyNotification,
  notificationQueue: [],
  sttText: '',
  agentPrompt: '',
  springAnimation: true,
  animationSpeed: 'medium' as const,
  shapeMode: 'notch' as const,

  setIdle: (force?: boolean) => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'idle') return prev;
    if (!force && (prev.state === 'expanded' || prev.state === 'maxExpand' || prev.state === 'guide' || prev.state === 'login' || prev.state === 'register' || prev.state === 'resetPassword' || prev.state === 'setPassword' || prev.state === 'payment' || prev.state === 'announcement' || prev.state === 'questionnaire' || prev.state === 'musicProvidersLogin' || prev.state === 'fileTransfer')) return prev;
    // 每次切换都传完整保护时长；快速反向切换时，原生画布可能仍比 prev.state 大。
    beginIslandWindowTransition(prev.state, 'idle');
    window.api?.collapseWindow(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.enableMousePassthrough();
    return { state: 'idle' as const, authReturnState: null };
  }),

  setHover: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'hover') return prev;
    beginIslandWindowTransition(prev.state, 'hover');
    window.api?.expandWindow(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    // 只记录从常驻歌词页进入 hover；从展开页等返回 hover 时不再沿用更早的歌词页。
    const hoverReturnLyrics = prev.state === 'hover'
      ? prev.hoverReturnLyrics
      : prev.state === 'lyrics' || prev.state === 'lyricsTranslation';
    return { hoverReturnLyrics, state: 'hover', authReturnState: null };
  }),

  setExpanded: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'expanded') return prev;
    beginIslandWindowTransition(prev.state, 'expanded');
    window.api?.expandWindowFull(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    return { state: 'expanded', authReturnState: null };
  }),

  setMaxExpand: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'maxExpand') return prev;
    beginIslandWindowTransition(prev.state, 'maxExpand');
    window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    return { state: 'maxExpand', authReturnState: null };
  }),

  setLogin: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'login') return prev;
    const standalone = isStandaloneRenderer();
    if (!standalone) {
      beginIslandWindowTransition(prev.state, 'login');
      window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
      window.api?.disableMousePassthrough();
    }
    const nextAuthReturnState = (prev.state === 'login' || prev.state === 'register' || prev.state === 'payment')
      ? prev.authReturnState
      : (standalone ? 'maxExpand' : prev.state);
    return { state: 'login', authReturnState: nextAuthReturnState };
  }),

  setRegister: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'register') return prev;
    const standalone = isStandaloneRenderer();
    if (!standalone) {
      beginIslandWindowTransition(prev.state, 'register');
      window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
      window.api?.disableMousePassthrough();
    }
    const nextAuthReturnState = (prev.state === 'login' || prev.state === 'register' || prev.state === 'payment')
      ? prev.authReturnState
      : (standalone ? 'maxExpand' : prev.state);
    return { state: 'register', authReturnState: nextAuthReturnState };
  }),

  setPayment: (context) => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'payment') return prev;
    const standalone = isStandaloneRenderer();
    if (!standalone) {
      beginIslandWindowTransition(prev.state, 'payment');
      window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
      window.api?.disableMousePassthrough();
    }
    const nextAuthReturnState = (prev.state === 'login' || prev.state === 'register' || prev.state === 'payment' || prev.state === 'setPassword')
      ? prev.authReturnState
      : (standalone ? 'maxExpand' : prev.state);
    return { state: 'payment', authReturnState: nextAuthReturnState, paymentContext: context ?? { type: 'pro' } };
  }),

  setSetPassword: (context) => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'setPassword') return prev;
    const standalone = isStandaloneRenderer();
    if (!standalone) {
      beginIslandWindowTransition(prev.state, 'setPassword');
      window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
      window.api?.disableMousePassthrough();
    }
    const nextAuthReturnState = (prev.state === 'login' || prev.state === 'register' || prev.state === 'payment' || prev.state === 'setPassword')
      ? prev.authReturnState
      : (standalone ? 'maxExpand' : prev.state);
    return { state: 'setPassword' as never, authReturnState: nextAuthReturnState, setPasswordContext: context };
  }),

  setMusicProvidersLogin: (provider = 'qishui') => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'musicProvidersLogin') return prev;
    const standalone = isStandaloneRenderer();
    if (!standalone) {
      beginIslandWindowTransition(prev.state, 'musicProvidersLogin');
      window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
      window.api?.disableMousePassthrough();
    }
    const nextAuthReturnState = (prev.state === 'login' || prev.state === 'register' || prev.state === 'payment' || prev.state === 'setPassword' || prev.state === 'musicProvidersLogin')
      ? prev.authReturnState
      : (standalone ? 'maxExpand' : prev.state);
    return { state: 'musicProvidersLogin' as never, authReturnState: nextAuthReturnState, musicProviderLogin: provider };
  }),

  setFileTransfer: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'fileTransfer') return prev;
    const standalone = isStandaloneRenderer();
    if (!standalone) {
      beginIslandWindowTransition(prev.state, 'fileTransfer');
      window.api?.expandWindowFull(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
      window.api?.disableMousePassthrough();
    }
    const nextAuthReturnState = (prev.state === 'login' || prev.state === 'register' || prev.state === 'payment' || prev.state === 'setPassword' || prev.state === 'musicProvidersLogin' || prev.state === 'fileTransfer')
      ? prev.authReturnState
      : (standalone ? 'maxExpand' : prev.state);
    return { state: 'fileTransfer' as never, authReturnState: nextAuthReturnState };
  }),

  returnFromAuth: () => set((prev) => {
    if (prev.uiStateLocked) return prev;
    const standalone = isStandaloneRenderer();
    const authStates = ['login', 'register', 'payment', 'setPassword', 'resetPassword', 'musicProvidersLogin', 'fileTransfer'];
    const returnState = prev.authReturnState ?? 'maxExpand';
    const target = authStates.includes(returnState) ? 'maxExpand' : returnState;

    if (!standalone) {
      beginIslandWindowTransition(prev.state, target);
      if (target === 'idle') {
        window.api?.collapseWindow(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
        window.api?.enableMousePassthrough();
      } else if (target === 'hover') {
        window.api?.expandWindow(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
        window.api?.disableMousePassthrough();
      } else if (target === 'expanded') {
        window.api?.expandWindowFull(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
        window.api?.disableMousePassthrough();
      } else if (target === 'maxExpand' || target === 'guide' || target === 'announcement' || target === 'questionnaire') {
        window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
        window.api?.disableMousePassthrough();
      } else if (target === 'lyrics' || target === 'agentVoiceInput' || target === 'lyricsTranslation') {
        if (target === 'lyricsTranslation') {
          window.api?.expandWindowLyricsTranslation(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
        } else {
          window.api?.expandWindowLyrics(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
        }
        window.api?.enableMousePassthrough();
      } else if (target === 'notification' || target === 'agent' || target === 'stt' || target === 'cli') {
        window.api?.expandWindowNotification(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
        window.api?.disableMousePassthrough();
      }
    }
    return { state: target, authReturnState: null };
  }),

  setLyrics: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'lyrics') return prev;
    beginIslandWindowTransition(prev.state, 'lyrics');
    window.api?.expandWindowLyrics(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.enableMousePassthrough();
    return { state: 'lyrics', authReturnState: null };
  }),

  setLyricsTranslation: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'lyricsTranslation') return prev;
    beginIslandWindowTransition(prev.state, 'lyricsTranslation');
    window.api?.expandWindowLyricsTranslation(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.enableMousePassthrough();
    return { state: 'lyricsTranslation', authReturnState: null };
  }),

  setVideo: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'video') return prev;
    beginIslandWindowTransition(prev.state, 'video');
    // 视频态与歌词态同等尺寸（500×42），含播放/暂停按钮，需要接收鼠标事件。
    window.api?.expandWindowLyrics(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    return { state: 'video', authReturnState: null };
  }),

  setNotification: (data) => {
    const prev = get();
    if (prev.uiStateLocked && prev.state !== 'notification') return;
    if (prev.state === 'notification') {
      if ((prev.notification.type ?? 'default') === (data.type ?? 'default')) {
        // 同类通知就地合并刷新内容，不打断当前卡片（重复内容保留计数，新内容计数加一）。
        set({ notification: mergeNotificationData(prev.notification, data) });
      } else {
        // 异类通知入优先级队列，等当前卡片关闭后按优先级补展示，避免互相打断。
        set({ notificationQueue: enqueueNotification(prev.notificationQueue, data, Date.now()) });
      }
      return;
    }
    showNotification(set, get, data);
  },

  dismissNotification: () => {
    const prev = get();
    const alive = sortNotificationQueue(purgeExpiredNotifications(prev.notificationQueue, Date.now()));
    if (alive.length > 0) {
      const [next, ...rest] = alive;
      set({ notificationQueue: rest });
      showNotification(set, get, next.data);
      return;
    }
    if (prev.notificationQueue.length > 0) set({ notificationQueue: [] });
    get().settleIslandArbitration();
  },

  setGuide: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'guide') return prev;
    beginIslandWindowTransition(prev.state, 'guide');
    window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    return { state: 'guide' as const, authReturnState: null };
  }),

  setAnnouncement: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'announcement') return prev;
    beginIslandWindowTransition(prev.state, 'announcement');
    window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    return { state: 'announcement' as const, authReturnState: null };
  }),

  setQuestionnaire: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'questionnaire') return prev;
    beginIslandWindowTransition(prev.state, 'questionnaire');
    window.api?.expandWindowSettings(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    return { state: 'questionnaire' as const, authReturnState: null };
  }),

  setAgentVoiceInput: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'agentVoiceInput') return prev;
    beginIslandWindowTransition(prev.state, 'agentVoiceInput');
    window.api?.expandWindowLyrics(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.enableMousePassthrough();
    return { state: 'agentVoiceInput' as const, authReturnState: null };
  }),

  setStt: (text?: string) => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'stt') return prev;
    beginIslandWindowTransition(prev.state, 'stt');
    window.api?.expandWindowNotification(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    return { state: 'stt' as const, sttText: text ?? '', authReturnState: null };
  }),

  setAgent: (prompt?: string) => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'agent') return prev;
    beginIslandWindowTransition(prev.state, 'agent');
    window.api?.expandWindowNotification(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    return { state: 'agent' as const, agentPrompt: prompt ?? prev.sttText ?? '', authReturnState: null };
  }),

  setCli: () => set((prev) => {
    if (prev.uiStateLocked && prev.state !== 'cli') return prev;
    beginIslandWindowTransition(prev.state, 'cli');
    // CLI 态与歌词态同等尺寸（500×42），单行紧凑展示会话状态。
    window.api?.expandWindowLyrics(getIslandMorphDuration(prev.animationSpeed, prev.springAnimation));
    window.api?.disableMousePassthrough();
    return { state: 'cli' as const, authReturnState: null };
  }),

  toggleUiStateLock: () => {
    const next = !get().uiStateLocked;
    set({ uiStateLocked: next });
    return next;
  },

  setHoverTab: (tab) => set({ hoverTab: tab }),
  setExpandTab: (tab) => set({ expandTab: tab }),
  setMaxExpandTab: (tab) => set({ maxExpandTab: tab, maxExpandLauncherVisible: false }),
  showMaxExpandLauncher: () => set({ maxExpandLauncherVisible: true }),
  setCliProvider: (provider) => {
    try {
      window.localStorage.setItem('eisland-cli-provider', provider);
    } catch {
      // 无持久化能力时仍保留当前渲染进程内的选择。
    }
    set({ cliProvider: provider });
  },
  setCliActive: (provider, active) => set((prev) => (
    prev.cliActiveByProvider[provider] === active
      ? prev
      : { cliActiveByProvider: { ...prev.cliActiveByProvider, [provider]: active } }
  )),
  submitIslandActivity: (input, options) => {
    const prev = get();
    const existing = prev.islandActivities.find((activity) => activity.id === input.id);
    // 同 id 重复提交保留 startedAt（同分先启动优先），新活动清手动覆盖回到评分仲裁。
    const nextActivities = existing
      ? prev.islandActivities.map((activity) => (activity.id === input.id
        ? { ...activity, kind: input.kind, provider: input.provider, relevanceScore: input.relevanceScore }
        : activity))
      : [...prev.islandActivities, { ...input, startedAt: Date.now() }];
    applyArbitration(set, get, nextActivities, existing ? prev.islandPrimaryOverrideId : null, false, options?.drive !== false);
  },

  retractIslandActivity: (id) => {
    const prev = get();
    if (!prev.islandActivities.some((activity) => activity.id === id)) return;
    // 活动撤回时同步释放指向它的关闭抑制、硬固定与软 pin。
    if (prev.islandDismissedId === id || prev.islandPinnedId === id || prev.islandSoftPin?.id === id) {
      set({
        ...(prev.islandDismissedId === id ? { islandDismissedId: null } : {}),
        ...(prev.islandPinnedId === id ? { islandPinnedId: null } : {}),
        ...(prev.islandSoftPin?.id === id ? { islandSoftPin: null } : {}),
      });
    }
    applyArbitration(
      set,
      get,
      prev.islandActivities.filter((activity) => activity.id !== id),
      prev.islandPrimaryOverrideId === id ? null : prev.islandPrimaryOverrideId,
    );
  },

  promoteIslandActivity: (id) => {
    const prev = get();
    if (!prev.islandActivities.some((activity) => activity.id === id)) return;
    // 用户主动提升视为重新关注该活动：清除关闭抑制与硬固定，改写为短时软 pin 防止被评分抢占。
    set({
      ...(prev.islandDismissedId ? { islandDismissedId: null } : {}),
      ...(prev.islandPinnedId ? { islandPinnedId: null } : {}),
      islandSoftPin: { id, until: Date.now() + ISLAND_SOFT_PIN_MS },
    });
    applyArbitration(set, get, prev.islandActivities, id, true);
  },

  toggleIslandPin: () => {
    const prev = get();
    if (prev.islandPinnedId) {
      set({ islandPinnedId: null });
      applyArbitration(set, get, prev.islandActivities, null, true);
      return;
    }
    const id = `cli:${prev.cliProvider}`;
    set({ islandPinnedId: id, islandSoftPin: null });
    applyArbitration(set, get, prev.islandActivities, prev.islandPrimaryOverrideId, true);
  },

  softPinIslandActivity: (id) => {
    set({ islandSoftPin: { id, until: Date.now() + ISLAND_SOFT_PIN_MS } });
  },

  dismissIslandPrimary: () => {
    const prev = get();
    const effective = resolveEffectiveOverride(prev.islandPinnedId, prev.islandSoftPin, prev.islandActivities, prev.islandPrimaryOverrideId, Date.now());
    const { primary } = resolveIslandTarget(prev.islandActivities, effective);
    set({
      islandDismissedId: primary?.id ?? null,
      ...(primary && prev.islandPinnedId === primary.id ? { islandPinnedId: null } : {}),
      ...(primary && prev.islandSoftPin?.id === primary.id ? { islandSoftPin: null } : {}),
    });
    get().setIdle(true);
  },

  settleIslandArbitration: () => {
    const prev = get();
    if (!ARBITRATION_DRIVABLE_STATES.has(prev.state)) return;
    // 用户已关闭的活动不参与回落仲裁；覆盖偏好指向被关闭活动时一并清除。
    const candidates = prev.islandDismissedId
      ? prev.islandActivities.filter((activity) => activity.id !== prev.islandDismissedId)
      : prev.islandActivities;
    const overrideId = prev.islandPrimaryOverrideId === prev.islandDismissedId ? null : prev.islandPrimaryOverrideId;
    // 回落必须离开当前页面（如通知卡），force 驱动避免「胜者未变」跳过切换。
    applyArbitration(set, get, candidates, overrideId, true);
  },

  setSpringAnimation: (enabled) => set({ springAnimation: enabled }),
  setAnimationSpeed: (speed) => set({ animationSpeed: speed }),
  setShapeMode: (mode) => set({ shapeMode: mode }),
});

export default createIslandSlice;
