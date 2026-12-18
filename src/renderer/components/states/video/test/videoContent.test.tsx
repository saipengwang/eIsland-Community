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
 * @file videoContent.test.tsx
 * @description 视频卡片测试 — 标题滚动。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderHook, resetHook, unmountHook } from '../../maxExpand/components/calendar/hooks/test/calendarHookHarness';
import { byClass, elements, text, type TreeElement } from '../../test/tree';
import VideoContent from '../videoContent';
import type { RefObject } from 'react';

interface VideoState {
  videoInfo: {
    title: string;
    isPlaying: boolean;
    sourceAppId: string;
    sourceType: string;
    iconDataUrl: string | null;
  } | null;
}
const leaves = vi.hoisted(() => ({
  state: {} as VideoState
}));
vi.mock('../../../../store/slices', () => ({
  default: (selector: (state: VideoState) => unknown) => selector(leaves.state)
}));
// 测试环境 react 由 harness 模拟，zustand 内部引用真实 react 会触发 hook 报错，浅比较直通即可
vi.mock('zustand/react/shallow', () => ({
  useShallow: (selector: unknown) => selector
}));
let resize: (() => void) | undefined;
const observe = vi.fn();
const disconnect = vi.fn();
/** 将原生对象接入真实 ref。
 * @param node - 节点
 * @param value - 原生对象或卸载后的 null
 */
function attach(node: TreeElement, value: unknown): void {
  const ref = node.props.ref as RefObject<unknown>;
  ref.current = value;
}

describe('视频卡片', () => {
  beforeEach(() => {
    leaves.state = {
      videoInfo: {
        title: '一个足够长的视频标题用来触发滚动播放效果',
        isPlaying: true,
        sourceAppId: 'com.bilibili.bilibiliPC',
        sourceType: 'smtc',
        iconDataUrl: null
      }
    };
    resize = undefined;
    observe.mockReset();
    disconnect.mockReset();
    vi.stubGlobal('ResizeObserver', class {
      observe = observe;

      disconnect = disconnect;

      unobserve = vi.fn();

      constructor(callback: () => void) {
        resize = callback;
      }
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('标题过长时滚动播放，内容或容器变化重新测量', () => {
    resetHook();
    let tree = renderHook(VideoContent);
    flushHookEffects();
    expect(elements(tree).some((element) => String(element.props.className).includes('scrolling'))).toBe(false);
    unmountHook();
    resetHook();
    tree = renderHook(VideoContent);
    const outer = { clientWidth: 120 };
    const inner = { scrollWidth: 300 };
    attach(byClass(tree, 'video-state-title-wrap'), outer);
    attach(byClass(tree, 'video-state-title'), inner);
    flushHookEffects();
    expect(observe).toHaveBeenCalledWith(outer);
    expect(byClass(renderHook(VideoContent), 'scrolling').props.style).toEqual({
      '--marquee-dist': '-180px',
      '--marquee-dur': '4.5s'
    });
    inner.scrollWidth = 320;
    resize?.();
    expect(byClass(renderHook(VideoContent), 'scrolling').props.style).toEqual({
      '--marquee-dist': '-200px',
      '--marquee-dur': '5s'
    });
    inner.scrollWidth = 121;
    resize?.();
    expect(elements(renderHook(VideoContent)).some((element) => String(element.props.className).includes('scrolling'))).toBe(false);
    attach(byClass(tree, 'video-state-title'), null);
    resize?.();
    expect(elements(renderHook(VideoContent)).some((element) => String(element.props.className).includes('scrolling'))).toBe(false);
    unmountHook();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
  it('标题未溢出时保持静止且显示完整标题', () => {
    resetHook();
    const tree = renderHook(VideoContent);
    flushHookEffects();
    expect(text(byClass(tree, 'video-state-title'))).toContain('一个足够长的视频标题');
    expect(elements(tree).some((element) => String(element.props.className).includes('scrolling'))).toBe(false);
    unmountHook();
  });
});
