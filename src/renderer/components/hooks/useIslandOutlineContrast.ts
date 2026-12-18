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
 * @file useIslandOutlineContrast.ts
 * @description 灵动岛轮廓增强 Hook：按三态模式把轮廓环色与透明度写到壳层元素 CSS 变量，自动模式向后端采样对比度建议。
 * @author 鸡哥
 */

import { useEffect } from 'react';
import {
  DEFAULT_ISLAND_OUTLINE_MODE,
  ISLAND_OUTLINE_MODE_STORE_KEY,
  normalizeIslandOutlineMode,
  type IslandOutlineMode,
} from '../states/maxExpand/components/setting/config/settingsTabConfig';
import type { IslandOutlineContrastAdvice } from '../../../tauri/types';

// 存储键与模式语义单一来源在 settingsTabConfig，此处转发导出供运行时与设置同步复用。
export { DEFAULT_ISLAND_OUTLINE_MODE, ISLAND_OUTLINE_MODE_STORE_KEY, normalizeIslandOutlineMode };
export type { IslandOutlineMode };

const OUTLINE_RGB_VARIABLE = '--island-outline-rgb';
const OUTLINE_ALPHA_VARIABLE = '--island-outline-alpha';
const ALWAYS_OUTLINE_ALPHA = '0.45';
const SAMPLE_DEBOUNCE_MS = 300;
const FALLBACK_SAMPLE_INTERVAL_MS = 60_000;

/**
 * 计算给定视觉主题下岛背景的相对亮度（WCAG 2.x 公式）。
 * @param dark - 当前视觉主题是否暗色，true 按纯黑背景处理。
 * @returns 岛背景相对亮度（0-1）；暗色返回 0，浅色按 #f5f5f7 (245,245,247) 计算。
 */
export function islandLuminanceForTheme(dark: boolean): number {
  if (dark) return 0;
  const linearize = (channel: number): number => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(245) + 0.7152 * linearize(245) + 0.0722 * linearize(247);
}

interface UseIslandOutlineContrastOptions {
  outlineModeRef: React.MutableRefObject<IslandOutlineMode>;
}

/**
 * 灵动岛轮廓增强：off 关闭补偿、always 固定增强、auto 按后端对比度建议动态补偿。
 * @param options - 轮廓增强运行时参数，模式 ref 由设置同步 Hook 维护并在变更后派发重建事件。
 */
export function useIslandOutlineContrast(options: UseIslandOutlineContrastOptions): void {
  const { outlineModeRef } = options;

  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    let unsubscribeAdvice: (() => void) | null = null;
    let unsubscribePosition: (() => void) | null = null;
    let themeObserver: MutationObserver | null = null;
    let pendingSample: Promise<void> | null = null;
    let disposed = false;

    const shellStyle = (): CSSStyleDeclaration | null => {
      const shell = document.querySelector<HTMLElement>('.island-shell');
      return shell ? shell.style : null;
    };
    // 视觉主题以 data-theme 属性为准；旧桥接或测试替身可能缺 getAttribute，缺省按暗色处理。
    const isDarkTheme = (): boolean => document.documentElement.getAttribute?.('data-theme') !== 'light';
    const clearOutlineVariables = (): void => {
      const style = shellStyle();
      if (!style) return;
      style.removeProperty(OUTLINE_RGB_VARIABLE);
      style.removeProperty(OUTLINE_ALPHA_VARIABLE);
    };
    const applyAdvice = (advice: IslandOutlineContrastAdvice): void => {
      if (!advice || !Array.isArray(advice.rgb) || advice.rgb.length !== 3 || !Number.isFinite(advice.alpha)) return;
      const style = shellStyle();
      if (!style) return;
      const [r, g, b] = advice.rgb;
      // shell.css 使用旧版 rgb() 逗号语法，环色变量必须写成 "r, g, b"。
      style.setProperty(OUTLINE_RGB_VARIABLE, `${r}, ${g}, ${b}`);
      style.setProperty(OUTLINE_ALPHA_VARIABLE, String(advice.alpha));
    };
    const applyModeCss = (mode: IslandOutlineMode): void => {
      const style = shellStyle();
      if (!style) return;
      if (mode === 'off') {
        if (isDarkTheme()) {
          // 暗色下关闭即隐藏轮廓环；环色变量不动。
          style.setProperty(OUTLINE_ALPHA_VARIABLE, '0');
        } else {
          // 浅色下移除内联变量，恢复 CSS 默认 .16 黑环（既有补偿，完全回到现状）。
          style.removeProperty(OUTLINE_RGB_VARIABLE);
          style.removeProperty(OUTLINE_ALPHA_VARIABLE);
        }
        return;
      }
      if (mode === 'always') {
        // 固定增强透明度，环色交回主题 CSS 默认。
        style.removeProperty(OUTLINE_RGB_VARIABLE);
        style.setProperty(OUTLINE_ALPHA_VARIABLE, ALWAYS_OUTLINE_ALPHA);
      }
    };
    const requestSample = async (): Promise<void> => {
      try {
        // 串行采样：等上一次采样结束再发起新请求，避免并发建议乱序写 CSS。
        await pendingSample;
        const dark = isDarkTheme();
        const advice = await window.api?.islandOutlineContrastRequest?.(islandLuminanceForTheme(dark), dark);
        if (disposed || !advice || outlineModeRef.current !== 'auto') return;
        applyAdvice(advice);
      } catch {
        // 采样失败静默保持 CSS 默认轮廓，不影响岛渲染。
      }
    };
    // 所有触发源统一 300ms 防抖合并，重复触发重置计时。
    const scheduleSample = (): void => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        // 采样 Promise 交给 pendingSample 追踪（内部已静默异常），避免悬空 Promise。
        pendingSample = requestSample();
      }, SAMPLE_DEBOUNCE_MS);
    };
    const teardownAutoSampling = (): void => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
      unsubscribeAdvice?.();
      unsubscribeAdvice = null;
      unsubscribePosition?.();
      unsubscribePosition = null;
    };
    const reconcile = (): void => {
      const { current: mode } = outlineModeRef;
      teardownAutoSampling();
      applyModeCss(mode);
      if (mode !== 'auto') return;
      // auto：订阅后端建议推送，并在拖动结束时主动重新采样。
      unsubscribeAdvice = window.api?.onIslandOutlineContrast?.((advice) => {
        if (!disposed && outlineModeRef.current === 'auto') applyAdvice(advice);
      }) ?? null;
      unsubscribePosition = window.api?.onIslandPositionOffsetChanged?.(() => scheduleSample()) ?? null;
      fallbackTimer = setInterval(() => scheduleSample(), FALLBACK_SAMPLE_INTERVAL_MS);
      scheduleSample();
    };

    // 主题切换只改 data-theme 属性（无事件），用 MutationObserver 兜底；
    // auto 模式重新采样，off/always 模式按新主题重应用固定 CSS。
    if (typeof MutationObserver === 'function') {
      themeObserver = new MutationObserver(() => {
        if (outlineModeRef.current === 'auto') scheduleSample();
        else applyModeCss(outlineModeRef.current);
      });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
    window.addEventListener('island-outline-mode-config-updated', reconcile);
    reconcile();

    return () => {
      disposed = true;
      window.removeEventListener('island-outline-mode-config-updated', reconcile);
      teardownAutoSampling();
      themeObserver?.disconnect();
      themeObserver = null;
      clearOutlineVariables();
    };
  }, [outlineModeRef]);
}
