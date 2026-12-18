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
 * @file islandDetachedBadges.test.ts
 * @description 分离角标的渲染门槛、两侧定位、图标选择与点按/长按手势测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IslandDetachedBadges from '../islandDetachedBadges';
import { elements, findElement, invoke, resetState, textContent } from '../../test/elementHarness';
import { AgentIcon } from '../../../utils/SvgIcon';
import type { IslandActivity } from '../../../store/slices/islandArbiter';

const store = vi.hoisted(() => ({
  detachedIslandActivities: [] as Array<{ id: string; kind: string; provider?: string; relevanceScore: number; startedAt: number }>,
  state: 'idle',
  shapeMode: 'notch',
  videoInfo: null as null | { iconDataUrl?: string | null; title: string },
  coverImage: null as string | null,
  isPlaying: false,
  promoteIslandActivity: vi.fn(),
  setExpanded: vi.fn(),
}));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  ...(await import('../../test/elementHarness')).hookMocks,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => options?.name ? `${key}:${options.name as string}` : key }) }));
vi.mock('zustand/react/shallow', () => ({ useShallow: (selector: unknown) => selector }));
vi.mock('../../../store/isLandStore', () => ({ default: (selector: (state: typeof store) => unknown) => selector(store) }));

/**
 * 构造一个角标活动候选。
 * @param id - 活动 id。
 * @param kind - 活动类型。
 * @param provider - CLI 提供方。
 * @returns 活动对象。
 */
function activity(id: string, kind: IslandActivity['kind'], provider?: IslandActivity['provider']): IslandActivity {
  return { id, kind, provider, relevanceScore: 50, startedAt: 1 };
}

/**
 * 取当前渲染出的全部角标按钮。
 * @returns 角标按钮元素列表。
 */
function badges() {
  return elements(IslandDetachedBadges()).filter((node) => node.props.className === 'island-detached-badge');
}

beforeEach(() => {
  vi.clearAllMocks();
  resetState();
  store.detachedIslandActivities = [];
  store.state = 'idle';
  store.shapeMode = 'notch';
  store.videoInfo = null;
  store.coverImage = null;
  store.isPlaying = false;
});
afterEach(() => { vi.useRealTimers(); });

describe('分离角标渲染门槛', () => {
  it('无分离活动时不渲染', () => {
    expect(IslandDetachedBadges()).toBeNull();
  });

  it.each(['hover', 'expanded', 'maxExpand', 'agentVoiceInput'])('交互页 %s 不渲染角标', (state) => {
    store.state = state;
    store.detachedIslandActivities = [activity('music', 'music')];
    expect(IslandDetachedBadges()).toBeNull();
  });
});

describe('分离角标定位与标签', () => {
  it('第一个角标贴右侧、第二个贴左侧，并带切换提示标签', () => {
    store.detachedIslandActivities = [activity('music', 'music'), activity('video', 'video')];
    const [right, left] = badges();
    expect(right.props.style).toEqual({ left: 'calc(50% + 140px)', top: '4px' });
    expect(left.props.style).toEqual({ left: 'calc(50% - 174px)', top: '4px' });
    expect(right.props['aria-label']).toBe('island.detached.switchTo:island.detached.kind.music');
    expect(left.props.title).toBe('island.detached.switchTo:island.detached.kind.video');
  });

  it.each([
    { state: 'notification', shapeMode: 'notch', offset: 260, top: 27 },
    { state: 'lyricsTranslation', shapeMode: 'notch', offset: 260, top: 13 },
    { state: 'lyricsTranslation', shapeMode: 'pill', offset: 260, top: 13 },
    { state: 'cli', shapeMode: 'pill', offset: 220, top: 4 },
    { state: 'notification', shapeMode: 'pill', offset: 220, top: 5 },
  ])('按 $shapeMode/$state 岛体尺寸对齐（偏移 $offset、顶部 $top）', ({ state, shapeMode, offset, top }) => {
    store.state = state;
    store.shapeMode = shapeMode;
    store.detachedIslandActivities = [activity('music', 'music')];
    expect(badges()[0].props.style).toEqual({ left: `calc(50% + ${offset}px)`, top: `${top}px` });
  });
});

describe('分离角标图标', () => {
  it('CLI 角标使用提供方品牌图标，claude/qoder 保留原色其余单色', () => {
    store.detachedIslandActivities = [activity('cli:codex', 'cli', 'codex'), activity('cli:claude', 'cli', 'claude')];
    const [codex, claude] = badges();
    const codexIcon = findElement(codex, (node) => node.type === 'img');
    expect(codexIcon.props.src).toBe(AgentIcon.CODEX);
    expect(codexIcon.props.className).toBe('island-detached-badge-icon');
    const claudeIcon = findElement(claude, (node) => node.type === 'img');
    expect(claudeIcon.props.src).toBe(AgentIcon.CLAUDE);
    expect(claudeIcon.props.className).toBe('island-detached-badge-icon no-filter');
    store.detachedIslandActivities = [activity('cli:qoder', 'cli', 'qoder')];
    const qoderIcon = findElement(badges()[0], (node) => node.type === 'img');
    expect(qoderIcon.props.src).toBe(AgentIcon.QODER);
    expect(qoderIcon.props.className).toBe('island-detached-badge-icon no-filter');
  });

  it('视频角标优先来源图标，缺失时显示占位符号', () => {
    store.detachedIslandActivities = [activity('video', 'video')];
    store.videoInfo = { iconDataUrl: 'data:image/png;base64,x', title: '视频' };
    expect(findElement(badges()[0], (node) => node.type === 'img').props.src).toBe('data:image/png;base64,x');
    store.videoInfo = null;
    expect(textContent(badges()[0])).toBe('▶');
  });

  it('音乐角标优先封面，缺失时显示占位符号', () => {
    store.detachedIslandActivities = [activity('music', 'music')];
    store.coverImage = 'https://example.test/cover.png';
    const icon = findElement(badges()[0], (node) => node.type === 'img');
    expect(icon.props.src).toBe('https://example.test/cover.png');
    expect(icon.props.className).toBe('island-detached-badge-icon no-filter cover paused');
    store.coverImage = null;
    expect(textContent(badges()[0])).toBe('♪');
  });

  it('音乐角标封面随播放状态旋转，暂停时冻结', () => {
    store.detachedIslandActivities = [activity('music', 'music')];
    store.coverImage = 'https://example.test/cover.png';
    store.isPlaying = true;
    expect(findElement(badges()[0], (node) => node.type === 'img').props.className).toBe('island-detached-badge-icon no-filter cover');
    store.isPlaying = false;
    expect(findElement(badges()[0], (node) => node.type === 'img').props.className).toBe('island-detached-badge-icon no-filter cover paused');
  });
});

describe('分离角标手势', () => {
  it('点按切换主活动但不展开', () => {
    store.detachedIslandActivities = [activity('music', 'music')];
    invoke(badges()[0], 'onClick');
    expect(store.promoteIslandActivity).toHaveBeenCalledExactlyOnceWith('music');
    expect(store.setExpanded).not.toHaveBeenCalled();
  });

  it('长按 500ms 切换并展开，随后的 click 被抑制', () => {
    vi.useFakeTimers();
    store.detachedIslandActivities = [activity('music', 'music')];
    const [badge] = badges();
    invoke(badge, 'onPointerDown');
    vi.advanceTimersByTime(499);
    expect(store.promoteIslandActivity).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(store.promoteIslandActivity).toHaveBeenCalledExactlyOnceWith('music');
    expect(store.setExpanded).toHaveBeenCalledOnce();
    invoke(badge, 'onClick');
    expect(store.promoteIslandActivity).toHaveBeenCalledOnce();
    invoke(badge, 'onClick');
    expect(store.promoteIslandActivity).toHaveBeenCalledTimes(2);
  });

  it.each(['onPointerUp', 'onPointerLeave'])('%s 提前结束长按，点按仍正常切换', (eventName) => {
    vi.useFakeTimers();
    store.detachedIslandActivities = [activity('music', 'music')];
    const [badge] = badges();
    invoke(badge, 'onPointerDown');
    vi.advanceTimersByTime(300);
    invoke(badge, eventName);
    vi.advanceTimersByTime(300);
    expect(store.promoteIslandActivity).not.toHaveBeenCalled();
    expect(store.setExpanded).not.toHaveBeenCalled();
    invoke(badge, 'onClick');
    expect(store.promoteIslandActivity).toHaveBeenCalledExactlyOnceWith('music');
  });
});
