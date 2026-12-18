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
 * @file useIslandOutlineContrast.test.ts
 * @description 轮廓增强 Hook 的三态 CSS 变量、采样防抖、主题切换与卸载清理测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lifecycleHooks } from '../../components/test/contentLifecycleHarness';
import { hookMocks } from '../../test/elementHarness';
import { browser, renderWithHooks, resetBrowser, runEffects, settle, unmountHooks } from '../../../test/authHookHarness';
import { islandLuminanceForTheme, useIslandOutlineContrast } from '../useIslandOutlineContrast';
import type { IslandOutlineContrastAdvice } from '../../../../tauri/types';
import type { IslandOutlineMode } from '../useIslandOutlineContrast';
vi.mock('react', async (load) => ({ ...(await load<typeof import('react')>()), ...hookMocks, ...lifecycleHooks }));

const RGB_KEY = '--island-outline-rgb';
const ALPHA_KEY = '--island-outline-alpha';
const shellValues = new Map<string, string>();
const shellStyle = {
  setProperty: vi.fn((key: string, value: string) => { shellValues.set(key, value); }),
  removeProperty: vi.fn((key: string) => { shellValues.delete(key); }),
  getPropertyValue: vi.fn((key: string) => shellValues.get(key) ?? ''),
};
let theme = 'dark';
const request = vi.fn((): Promise<IslandOutlineContrastAdvice> => Promise.resolve({ rgb: [255, 255, 255], alpha: 0.35 }));
const unsubscribeAdvice = vi.fn();
const unsubscribePosition = vi.fn();
let pushAdvice: (advice: IslandOutlineContrastAdvice) => void = () => {};
let notifyPosition: () => void = () => {};
const onIslandOutlineContrast = vi.fn((handler: (advice: IslandOutlineContrastAdvice) => void) => {
  pushAdvice = handler;
  return unsubscribeAdvice;
});
const onIslandPositionOffsetChanged = vi.fn((handler: () => void) => {
  notifyPosition = handler;
  return unsubscribePosition;
});

const observers: { trigger: () => void }[] = [];

/** 主题属性观察器测试替身，捕获回调供测试手动触发。 */
class FakeMutationObserver {
  private readonly callback: () => void;

  readonly observe = vi.fn();

  readonly disconnect = vi.fn();

  /**
   * 记录主题变化回调并登记实例。
   * @param callback - 真实观察器检测到属性变化时触发的回调。
   */
  constructor(callback: () => void) {
    this.callback = callback;
    observers.push(this);
  }

  /** 手动触发一次捕获的主题变化回调。 */
  trigger(): void {
    this.callback();
  }
}

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(0); resetBrowser();
  shellValues.clear(); observers.length = 0; theme = 'dark';
  shellStyle.setProperty.mockImplementation((key, value) => { shellValues.set(key, value); });
  shellStyle.removeProperty.mockImplementation((key) => { shellValues.delete(key); });
  request.mockImplementation(() => Promise.resolve({ rgb: [255, 255, 255], alpha: 0.35 }));
  unsubscribeAdvice.mockClear(); unsubscribePosition.mockClear();
  vi.stubGlobal('document', {
    documentElement: { getAttribute: (name: string) => (name === 'data-theme' ? theme : null) },
    querySelector: (selector: string) => (selector === '.island-shell' ? { style: shellStyle } : null),
  });
  vi.stubGlobal('MutationObserver', FakeMutationObserver);
  vi.stubGlobal('window', Object.assign(browser, {
    api: { onIslandOutlineContrast, onIslandPositionOffsetChanged, ...browser.api, islandOutlineContrastRequest: request },
  }));
});
afterEach(() => { unmountHooks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/**
 * 用给定模式引用挂载真实 Hook。
 * @param mode - 初始轮廓增强模式。
 * @returns 可在运行时修改的模式引用。
 */
function mount(mode: IslandOutlineMode = 'auto') {
  const input = { outlineModeRef: { current: mode } };
  renderWithHooks(() => useIslandOutlineContrast(input)); runEffects(); return input;
}

describe('useIslandOutlineContrast 实际 CSS 变量与采样边界', () => {
  it('islandLuminanceForTheme 暗色为0，浅色按 WCAG 公式计算 #f5f5f7', () => {
    expect(islandLuminanceForTheme(true)).toBe(0);
    expect(islandLuminanceForTheme(false)).toBeCloseTo(0.9143, 3);
  });
  it('off 模式暗色写零透明度且保留环色，不发起采样', async () => {
    shellValues.set(RGB_KEY, '1, 2, 3');
    mount('off'); await vi.advanceTimersByTimeAsync(1000);
    expect(shellValues.get(ALPHA_KEY)).toBe('0');
    expect(shellValues.get(RGB_KEY)).toBe('1, 2, 3');
    expect(request).not.toHaveBeenCalled();
  });
  it('off 模式浅色移除两个内联变量恢复默认黑环', () => {
    shellValues.set(RGB_KEY, '1, 2, 3'); shellValues.set(ALPHA_KEY, '0.4');
    theme = 'light'; mount('off');
    expect(shellValues.has(RGB_KEY)).toBe(false);
    expect(shellValues.has(ALPHA_KEY)).toBe(false);
    expect(shellStyle.removeProperty).toHaveBeenCalledWith(RGB_KEY);
    expect(shellStyle.removeProperty).toHaveBeenCalledWith(ALPHA_KEY);
  });
  it('always 模式固定 0.45 并把环色交回主题 CSS', async () => {
    shellValues.set(RGB_KEY, '1, 2, 3');
    mount('always'); await vi.advanceTimersByTimeAsync(1000);
    expect(shellValues.get(ALPHA_KEY)).toBe('0.45');
    expect(shellValues.has(RGB_KEY)).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
  it('auto 模式暗色按零亮度请求并把建议写成逗号分隔环色', async () => {
    mount(); await vi.advanceTimersByTimeAsync(300);
    expect(request).toHaveBeenCalledWith(0, true);
    expect(shellValues.get(RGB_KEY)).toBe('255, 255, 255');
    expect(shellValues.get(ALPHA_KEY)).toBe('0.35');
  });
  it('auto 模式浅色按 WCAG 亮度请求', async () => {
    theme = 'light'; mount(); await vi.advanceTimersByTimeAsync(300);
    expect(request).toHaveBeenCalledWith(expect.closeTo(0.9143, 3), false);
  });
  it('auto 模式应用后端推送的建议', () => {
    mount();
    pushAdvice({ rgb: [10, 20, 30], alpha: 0.5 });
    expect(shellValues.get(RGB_KEY)).toBe('10, 20, 30');
    expect(shellValues.get(ALPHA_KEY)).toBe('0.5');
  });
  it('非法建议被忽略不写 CSS', async () => {
    request.mockImplementation(() => Promise.resolve({ rgb: [1, 2] as unknown as [number, number, number], alpha: 0.5 }));
    mount(); await vi.advanceTimersByTimeAsync(300);
    pushAdvice({ rgb: [1, 2, 3], alpha: Number.NaN });
    expect(shellValues.size).toBe(0);
  });
  it('300ms 防抖合并位置事件与挂载触发', async () => {
    mount(); await vi.advanceTimersByTimeAsync(200);
    notifyPosition(); await vi.advanceTimersByTimeAsync(200);
    expect(request).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledOnce();
  });
  it('60s 兜底定时器重新采样', async () => {
    mount(); await vi.advanceTimersByTimeAsync(300);
    expect(request).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_300);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('模式切换事件即时生效并退订自动采样', async () => {
    const input = mount(); await vi.advanceTimersByTimeAsync(300);
    input.outlineModeRef.current = 'always';
    browser.dispatchEvent(new Event('island-outline-mode-config-updated'));
    expect(shellValues.get(ALPHA_KEY)).toBe('0.45');
    expect(unsubscribeAdvice).toHaveBeenCalled();
    input.outlineModeRef.current = 'off';
    browser.dispatchEvent(new Event('island-outline-mode-config-updated'));
    expect(shellValues.get(ALPHA_KEY)).toBe('0');
  });
  it('采样失败静默保持默认轮廓', async () => {
    request.mockRejectedValueOnce(new Error('ipc-down'));
    mount(); await vi.advanceTimersByTimeAsync(300);
    expect(shellValues.size).toBe(0);
  });
  it('主题属性变化时 off 模式按新主题重应用', () => {
    mount('off');
    expect(shellValues.get(ALPHA_KEY)).toBe('0');
    theme = 'light'; observers[0].trigger();
    expect(shellValues.has(ALPHA_KEY)).toBe(false);
    expect(shellValues.has(RGB_KEY)).toBe(false);
  });
  it('主题属性变化时 auto 模式重新采样', async () => {
    mount(); await vi.advanceTimersByTimeAsync(300);
    theme = 'light'; observers[0].trigger(); await vi.advanceTimersByTimeAsync(300);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith(expect.closeTo(0.9143, 3), false);
  });
  it('卸载清理订阅、定时器与内联变量', async () => {
    mount(); await vi.advanceTimersByTimeAsync(300);
    unmountHooks();
    expect(shellValues.size).toBe(0);
    expect(unsubscribeAdvice).toHaveBeenCalled();
    expect(unsubscribePosition).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('卸载后未完成的采样返回不再写 CSS', async () => {
    let resolveAdvice!: (advice: IslandOutlineContrastAdvice) => void;
    request.mockImplementationOnce(() => new Promise((accept) => { resolveAdvice = accept; }));
    mount(); await vi.advanceTimersByTimeAsync(300);
    unmountHooks();
    resolveAdvice({ rgb: [9, 9, 9], alpha: 0.9 }); await settle();
    expect(shellValues.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
