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
 * @file useIslandSettingsSync.ts
 * @description 灵动岛设置读取与同步 Hook。
 * @author 鸡哥
 */

import { useEffect, useRef } from 'react';
import useIslandStore from '../../store/isLandStore';
import {
  ISLAND_BG_MEDIA_STORE_KEY,
  ISLAND_BG_IMAGE_STORE_KEY,
  ISLAND_BG_VIDEO_FIT_STORE_KEY,
  ISLAND_BG_VIDEO_MUTED_STORE_KEY,
  ISLAND_BG_VIDEO_LOOP_STORE_KEY,
  ISLAND_BG_VIDEO_VOLUME_STORE_KEY,
  ISLAND_BG_VIDEO_RATE_STORE_KEY,
  ISLAND_BG_VIDEO_HW_DECODE_STORE_KEY,
  LOCAL_ISLAND_BG_SYNC_EVENT,
  normalizeBgMediaConfig,
  resolveBgMediaPreviewUrl,
} from '../config/dynamicIslandConfig';
import { ISLAND_POSITION_LOCKED_STORE_KEY } from '../../../shared/storeKeys';
import { ISLAND_AUTO_DIM_ENABLED_STORE_KEY, ISLAND_AUTO_DIM_DELAY_STORE_KEY, DEFAULT_AUTO_DIM_DELAY_SEC } from './useIslandAutoDim';
import { ISLAND_OUTLINE_MODE_STORE_KEY, normalizeIslandOutlineMode } from './useIslandOutlineContrast';
import type { NotificationData } from '../../store/types';
import type { IslandBgMediaConfig, UpdateSourceKey } from '../config/dynamicIslandConfig';
import type { IslandOutlineMode } from './useIslandOutlineContrast';

interface UseIslandSettingsSyncOptions {
  language: string | undefined;
  initRef: React.MutableRefObject<boolean>;
  setNotificationRef: React.MutableRefObject<(data: NotificationData) => void>;
  applyBgMedia: (media: IslandBgMediaConfig | null, previewUrl: string | null) => void;
  expandLeaveIdleRef: React.MutableRefObject<boolean>;
  maxExpandLeaveIdleRef: React.MutableRefObject<boolean>;
  idleClickExpandRef: React.MutableRefObject<boolean>;
  bgOpacityRef: React.MutableRefObject<number>;
  bgBlurRef: React.MutableRefObject<number>;
  setBgVideoFit: React.Dispatch<React.SetStateAction<'cover' | 'contain'>>;
  setBgVideoMuted: React.Dispatch<React.SetStateAction<boolean>>;
  setBgVideoLoop: React.Dispatch<React.SetStateAction<boolean>>;
  setBgVideoVolume: React.Dispatch<React.SetStateAction<number>>;
  setBgVideoRate: React.Dispatch<React.SetStateAction<number>>;
  setBgVideoHwDecode: React.Dispatch<React.SetStateAction<boolean>>;
  autoDimEnabledRef: React.MutableRefObject<boolean>;
  autoDimDelayRef: React.MutableRefObject<number>;
  outlineModeRef: React.MutableRefObject<IslandOutlineMode>;
  positionLockedRef: React.MutableRefObject<boolean>;
}

/**
 * 同步存储中的灵动岛设置并监听配置变更。
 * @param options - 设置同步配置。
 */
export default function useIslandSettingsSync(options: UseIslandSettingsSyncOptions): void {
  const shapeEventReceived = useRef(false);
  const {
    language,
    initRef,
    setNotificationRef,
    applyBgMedia,
    expandLeaveIdleRef,
    maxExpandLeaveIdleRef,
    idleClickExpandRef,
    bgOpacityRef,
    bgBlurRef,
    setBgVideoFit,
    setBgVideoMuted,
    setBgVideoLoop,
    setBgVideoVolume,
    setBgVideoRate,
    setBgVideoHwDecode,
    autoDimEnabledRef,
    autoDimDelayRef,
    outlineModeRef,
    positionLockedRef,
  } = options;

  // MaxExpand 失焦收回开关（点击岛外任意区域收回）。默认开启，与 Rust 默认值一致。
  const maxExpandBlurCollapseRef = useRef(true);

  useEffect(() => {
    if (!initRef.current) {
      initRef.current = true;
      window.api?.enableMousePassthrough();
      window.api?.expandMouseleaveIdleGet?.().then((value) => { expandLeaveIdleRef.current = value; }).catch(() => {});
      window.api?.maxexpandMouseleaveIdleGet?.().then((value) => { maxExpandLeaveIdleRef.current = value; }).catch(() => {});
      window.api?.idleClickExpandGet?.().then((value) => { idleClickExpandRef.current = value; }).catch(() => {});
      Promise.resolve(window.api?.maxExpandBlurIdleGet?.()).then((value) => { if (typeof value === 'boolean') maxExpandBlurCollapseRef.current = value; }).catch(() => {});
      window.api?.storeRead?.(ISLAND_POSITION_LOCKED_STORE_KEY).then((value) => { positionLockedRef.current = value === true; }).catch(() => {});
      window.api?.storeRead?.(ISLAND_AUTO_DIM_ENABLED_STORE_KEY).then((value) => { autoDimEnabledRef.current = value === true; window.dispatchEvent(new Event('island-auto-dim-config-updated')); }).catch(() => {});
      window.api?.storeRead?.(ISLAND_AUTO_DIM_DELAY_STORE_KEY).then((value) => { autoDimDelayRef.current = typeof value === 'number' && Number.isFinite(value) ? Math.max(1, value) : DEFAULT_AUTO_DIM_DELAY_SEC; window.dispatchEvent(new Event('island-auto-dim-config-updated')); }).catch(() => {});
      const loadOutlineMode = async (): Promise<void> => {
        try {
          const value = await window.api?.storeRead?.(ISLAND_OUTLINE_MODE_STORE_KEY);
          outlineModeRef.current = normalizeIslandOutlineMode(value);
          window.dispatchEvent(new Event('island-outline-mode-config-updated'));
        } catch {
          // 读取失败保留默认 auto，不影响后续广播订阅。
        }
      };
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- init 块同步执行；读取异常已在 loadOutlineMode 内处理。
      void loadOutlineMode();
      window.api?.springAnimationGet?.().then((value) => { useIslandStore.getState().setSpringAnimation(value); }).catch(() => {});
      window.api?.animationSpeedGet?.().then((value) => {
        const speed = value === 'slow' || value === 'medium' || value === 'fast' ? value : 'medium';
        useIslandStore.getState().setAnimationSpeed(speed);
      }).catch(() => {});
      window.api?.shapeModeGet?.().then((value) => {
        if (shapeEventReceived.current) return;
        const mode = value === 'notch' || value === 'pill' ? value : 'notch';
        useIslandStore.getState().setShapeMode(mode);
      }).catch(() => {});

      Promise.all([
        window.api?.storeRead?.(ISLAND_BG_MEDIA_STORE_KEY),
        window.api?.storeRead?.(ISLAND_BG_IMAGE_STORE_KEY) as Promise<string | null>,
        window.api?.storeRead?.(ISLAND_BG_VIDEO_FIT_STORE_KEY) as Promise<'cover' | 'contain' | null>,
        window.api?.storeRead?.(ISLAND_BG_VIDEO_MUTED_STORE_KEY) as Promise<boolean | null>,
        window.api?.storeRead?.(ISLAND_BG_VIDEO_LOOP_STORE_KEY) as Promise<boolean | null>,
        window.api?.storeRead?.('island-bg-opacity') as Promise<number | null>,
        window.api?.storeRead?.('island-bg-blur') as Promise<number | null>,
        window.api?.storeRead?.(ISLAND_BG_VIDEO_VOLUME_STORE_KEY) as Promise<number | null>,
        window.api?.storeRead?.(ISLAND_BG_VIDEO_RATE_STORE_KEY) as Promise<number | null>,
        window.api?.storeRead?.(ISLAND_BG_VIDEO_HW_DECODE_STORE_KEY) as Promise<boolean | null>,
      ]).then(async ([mediaRaw, legacyImage, videoFit, videoMuted, videoLoop, bgOpacity, bgBlur, videoVolume, videoRate, videoHwDecode]) => {
        const el = document.getElementById('island-bg-layer');
        if (!el) return;
        if (videoFit === 'cover' || videoFit === 'contain') {
          setBgVideoFit(videoFit);
        }
        if (typeof videoMuted === 'boolean') {
          setBgVideoMuted(videoMuted);
        }
        if (typeof videoLoop === 'boolean') {
          setBgVideoLoop(videoLoop);
        }
        if (typeof videoVolume === 'number' && Number.isFinite(videoVolume)) {
          setBgVideoVolume(Math.max(0, Math.min(1, videoVolume)));
        }
        if (typeof videoRate === 'number' && Number.isFinite(videoRate)) {
          setBgVideoRate(Math.max(0.25, Math.min(3, videoRate)));
        }
        if (typeof videoHwDecode === 'boolean') {
          setBgVideoHwDecode(videoHwDecode);
        }
        if (typeof bgOpacity === 'number' && Number.isFinite(bgOpacity)) {
          bgOpacityRef.current = Math.max(0, Math.min(100, bgOpacity));
        }
        if (typeof bgBlur === 'number' && Number.isFinite(bgBlur)) {
          bgBlurRef.current = Math.max(0, Math.min(20, Math.round(bgBlur)));
        }
        const media = normalizeBgMediaConfig(mediaRaw)
          ?? (typeof legacyImage === 'string' ? normalizeBgMediaConfig(legacyImage) : null);
        if (media) {
          const previewUrl = await resolveBgMediaPreviewUrl(media);
          if (previewUrl) {
            applyBgMedia(media, previewUrl);
          }
        } else {
          el.style.opacity = String(bgOpacityRef.current / 100);
          const safeBlur = bgBlurRef.current;
          el.style.filter = safeBlur > 0 ? `blur(${safeBlur}px)` : 'none';
        }
      }).catch(() => {});
    }

    const unsubscribeSettings = window.api?.onSettingsChanged?.((channel: string, value: unknown) => {
      if (channel === 'shortcut:open-clipboard-history') {
        const store = useIslandStore.getState();
        store.setMaxExpandTab('clipboardHistory');
        store.setMaxExpand();
      }
      if (channel === 'shortcut:toggle-ui-lock') {
        const store = useIslandStore.getState();
        store.toggleUiStateLock();
      }
      if (channel === 'notification:show') {
        if (value && typeof value === 'object' && 'title' in (value) && 'body' in (value)) {
          setNotificationRef.current(value as NotificationData & {
            startupUpdateSource?: UpdateSourceKey;
            startupUpdateResolvedUrl?: string;
          });
        }
      }
      if (channel === 'island:opacity') {
        const v = typeof value === 'number' ? Math.max(10, Math.min(100, Math.round(value))) : 100;
        document.documentElement.style.setProperty('--island-opacity', String(v));
      }
      if (channel === 'island:expand-mouseleave-idle') {
        expandLeaveIdleRef.current = Boolean(value);
      }
      if (channel === 'island:maxexpand-mouseleave-idle') {
        maxExpandLeaveIdleRef.current = Boolean(value);
      }
      if (channel === 'island:idle-click-expand') {
        idleClickExpandRef.current = Boolean(value);
      }
      if (channel === 'island:maxexpand-blur-idle') {
        maxExpandBlurCollapseRef.current = Boolean(value);
      }
      if (channel === `store:${ISLAND_POSITION_LOCKED_STORE_KEY}`) {
        positionLockedRef.current = value === true;
      }
      if (channel === `store:${ISLAND_AUTO_DIM_ENABLED_STORE_KEY}`) {
        autoDimEnabledRef.current = value === true;
        window.dispatchEvent(new Event('island-auto-dim-config-updated'));
      }
      if (channel === `store:${ISLAND_AUTO_DIM_DELAY_STORE_KEY}`) {
        autoDimDelayRef.current = typeof value === 'number' && Number.isFinite(value) ? Math.max(1, value) : DEFAULT_AUTO_DIM_DELAY_SEC;
        window.dispatchEvent(new Event('island-auto-dim-config-updated'));
      }
      if (channel === `store:${ISLAND_OUTLINE_MODE_STORE_KEY}`) {
        outlineModeRef.current = normalizeIslandOutlineMode(value);
        window.dispatchEvent(new Event('island-outline-mode-config-updated'));
      }
      if (channel === 'island:spring-animation') {
        useIslandStore.getState().setSpringAnimation(Boolean(value));
      }
      if (channel === 'island:animation-speed') {
        const v = value === 'slow' || value === 'medium' || value === 'fast' ? value : 'medium';
        useIslandStore.getState().setAnimationSpeed(v);
      }
      if (channel === 'store:island-bg-media') {
        const media = normalizeBgMediaConfig(value);
        if (!media) {
          applyBgMedia(null, null);
          return;
        }
        resolveBgMediaPreviewUrl(media).then((previewUrl) => {
          if (!previewUrl) {
            applyBgMedia(null, null);
            return;
          }
          applyBgMedia(media, previewUrl);
        }).catch(() => {});
      }
      if (channel === 'store:island-bg-opacity') {
        const el = document.getElementById('island-bg-layer');
        if (!el) return;
        const v = typeof value === 'number' && Number.isFinite(value) ? value : 100;
        bgOpacityRef.current = Math.max(0, Math.min(100, v));
        el.style.opacity = String(bgOpacityRef.current / 100);
      }
      if (channel === 'store:island-bg-blur') {
        const el = document.getElementById('island-bg-layer');
        if (!el) return;
        const v = typeof value === 'number' && Number.isFinite(value) ? value : 0;
        bgBlurRef.current = Math.max(0, Math.min(20, Math.round(v)));
        el.style.filter = bgBlurRef.current > 0 ? `blur(${bgBlurRef.current}px)` : 'none';
      }
      if (channel === `store:${ISLAND_BG_VIDEO_FIT_STORE_KEY}`) {
        if (value === 'cover' || value === 'contain') {
          setBgVideoFit(value);
        }
      }
      if (channel === `store:${ISLAND_BG_VIDEO_MUTED_STORE_KEY}`) {
        if (typeof value === 'boolean') {
          setBgVideoMuted(value);
        }
      }
      if (channel === `store:${ISLAND_BG_VIDEO_LOOP_STORE_KEY}`) {
        if (typeof value === 'boolean') {
          setBgVideoLoop(value);
        }
      }
      if (channel === `store:${ISLAND_BG_VIDEO_VOLUME_STORE_KEY}`) {
        if (typeof value === 'number' && Number.isFinite(value)) {
          setBgVideoVolume(Math.max(0, Math.min(1, value)));
        }
      }
      if (channel === `store:${ISLAND_BG_VIDEO_RATE_STORE_KEY}`) {
        if (typeof value === 'number' && Number.isFinite(value)) {
          setBgVideoRate(Math.max(0.25, Math.min(3, value)));
        }
      }
      if (channel === `store:${ISLAND_BG_VIDEO_HW_DECODE_STORE_KEY}`) {
        if (typeof value === 'boolean') {
          setBgVideoHwDecode(value);
        }
      }
    });

    const localBgSyncHandler = (event: Event): void => {
      const customEvent = event as CustomEvent<{ media?: IslandBgMediaConfig | null; previewUrl?: string | null; opacity?: number; blur?: number; videoFit?: 'cover' | 'contain'; videoMuted?: boolean; videoLoop?: boolean; videoVolume?: number; videoRate?: number; videoHwDecode?: boolean }>;
      const {detail} = customEvent;
      if (!detail || typeof detail !== 'object') return;
      if ('media' in detail || 'previewUrl' in detail) {
        applyBgMedia(detail.media ?? null, detail.previewUrl ?? null);
      }
      if (detail.videoFit === 'cover' || detail.videoFit === 'contain') {
        setBgVideoFit(detail.videoFit);
      }
      if (typeof detail.videoMuted === 'boolean') {
        setBgVideoMuted(detail.videoMuted);
      }
      if (typeof detail.videoLoop === 'boolean') {
        setBgVideoLoop(detail.videoLoop);
      }
      if (typeof detail.videoVolume === 'number' && Number.isFinite(detail.videoVolume)) {
        setBgVideoVolume(Math.max(0, Math.min(1, detail.videoVolume)));
      }
      if (typeof detail.videoRate === 'number' && Number.isFinite(detail.videoRate)) {
        setBgVideoRate(Math.max(0.25, Math.min(3, detail.videoRate)));
      }
      if (typeof detail.videoHwDecode === 'boolean') {
        setBgVideoHwDecode(detail.videoHwDecode);
      }
    };
    window.addEventListener(LOCAL_ISLAND_BG_SYNC_EVENT, localBgSyncHandler);

    const autoDimLocalHandler = (event: Event): void => {
      const {detail} = (event as CustomEvent);
      if (!detail || typeof detail !== 'object') return;
      if (typeof detail.autoDimEnabled === 'boolean') {
        autoDimEnabledRef.current = detail.autoDimEnabled; window.dispatchEvent(new Event('island-auto-dim-config-updated'));
      }
      if (typeof detail.autoDimDelaySec === 'number' && Number.isFinite(detail.autoDimDelaySec)) {
        autoDimDelayRef.current = Math.max(1, detail.autoDimDelaySec); window.dispatchEvent(new Event('island-auto-dim-config-updated'));
      }
    };
    window.addEventListener('island-auto-dim-local-sync', autoDimLocalHandler);

    const outlineModeLocalHandler = (event: Event): void => {
      const {detail} = event as CustomEvent<unknown>;
      if (!detail || typeof detail !== 'object') return;
      const {mode} = detail as {mode?: unknown};
      if (mode === 'auto' || mode === 'always' || mode === 'off') {
        outlineModeRef.current = mode; window.dispatchEvent(new Event('island-outline-mode-config-updated'));
      }
    };
    window.addEventListener('island-outline-mode-local-sync', outlineModeLocalHandler);

    const positionLockLocalHandler = (event: Event): void => {
      const {detail} = (event as CustomEvent);
      if (!detail || typeof detail !== 'object' || typeof detail.locked !== 'boolean') return;
      positionLockedRef.current = detail.locked;
    };
    window.addEventListener('island-position-lock-local-sync', positionLockLocalHandler);

    // 失焦收回：点击岛外任意区域（其他应用窗口、桌面）导致岛窗口失焦时，
    // 展开态/最大展开态自动回到空闲态，替代"移出自动收回"的关闭方式。
    const blurCollapseHandler = (): void => {
      if (!maxExpandBlurCollapseRef.current) return;
      const store = useIslandStore.getState();
      if ((store.state !== 'maxExpand' && store.state !== 'expanded') || store.uiStateLocked) return;
      if (document.querySelector('.slider-captcha-overlay')) return;
      // 短延迟复查：webview 内部焦点抖动或瞬时弹窗不应直接收回。
      setTimeout(() => {
        if (!maxExpandBlurCollapseRef.current) return;
        const latest = useIslandStore.getState();
        if ((latest.state !== 'maxExpand' && latest.state !== 'expanded') || latest.uiStateLocked) return;
        if (document.hasFocus()) return;
        latest.setIdle(true);
      }, 120);
    };
    window.addEventListener('blur', blurCollapseHandler);

    // cleanup: 释放所有监听器，防止组件卸载后残留
    return () => {
      unsubscribeSettings?.();
      window.removeEventListener(LOCAL_ISLAND_BG_SYNC_EVENT, localBgSyncHandler);
      window.removeEventListener('island-auto-dim-local-sync', autoDimLocalHandler);
      window.removeEventListener('island-outline-mode-local-sync', outlineModeLocalHandler);
      window.removeEventListener('island-position-lock-local-sync', positionLockLocalHandler);
      window.removeEventListener('blur', blurCollapseHandler);
    };
  }, [
    language,
    initRef,
    setNotificationRef,
    applyBgMedia,
    expandLeaveIdleRef,
    maxExpandLeaveIdleRef,
    idleClickExpandRef,
    bgOpacityRef,
    bgBlurRef,
    setBgVideoFit,
    setBgVideoMuted,
    setBgVideoLoop,
    setBgVideoVolume,
    setBgVideoRate,
    setBgVideoHwDecode,
    autoDimEnabledRef,
    autoDimDelayRef,
    outlineModeRef,
    positionLockedRef,
  ]);

  useEffect(() => window.api?.onShapeModeChanged?.((mode) => {
    shapeEventReceived.current = true;
    useIslandStore.getState().setShapeMode(mode === 'pill' ? 'pill' : 'notch');
  }), []);
}
