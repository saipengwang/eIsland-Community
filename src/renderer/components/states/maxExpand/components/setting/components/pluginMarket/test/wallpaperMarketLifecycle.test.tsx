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
 * @file wallpaperMarketLifecycle.test.tsx
 * @description 壁纸市场真实加载、分页、请求竞争、本地搜索与应用生命周期测试（开源图库聚合数据源）。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred, elements, find, flushEffects, render, resetLifecycle, settle, text, trigger, unmount } from '../../about/test/settingsLifecycleHarness';
import type { ReactElement } from 'react';
import type { OpenWallpaperItem, OpenWallpaperSnapshot } from '../../../../../../../../api/wallpaper/openWallpaperApi';
const WallpaperMarketSection = (await import('../wallpaperMarketSection')).default;
const {
  WallpaperCardSkeletonList
} = await import('../wallpaperCardSkeleton');
const io = vi.hoisted(() => ({
  load: vi.fn<(minCount: number) => Promise<OpenWallpaperSnapshot>>(),
  store: vi.fn<(key: string) => Promise<unknown>>()
}));
vi.mock('../../../../../../../../api/wallpaper/openWallpaperApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../../../../api/wallpaper/openWallpaperApi')>()),
  loadOpenWallpapersUpTo: io.load
}));
const onApply = vi.fn<(url: string, options?: {
  type?: 'image' | 'video';
}) => void>();
const onSearch = vi.fn<(next: boolean | ((previous: boolean) => boolean)) => void>();
const onDetail = vi.fn<(open: boolean) => void>();
let searchExpanded = false;
let withDetailListener = true;
/** 创建开源图库返回的真实结构壁纸。
 * @param fields - 数据源字段差异
 * @returns 壁纸项目
 */
function item(fields: Partial<OpenWallpaperItem> = {}): OpenWallpaperItem {
  return {
    id: 1,
    source: 'bing',
    title: 'Ocean',
    author: 'Bing',
    description: 'Calm sea',
    thumbUrl: 'https://asset/640',
    previewUrl: 'https://asset/1920',
    originalUrl: 'https://asset/original',
    ...fields
  };
}
/** 渲染真实市场组件。
 * @returns 当前元素树
 */
function view(): ReactElement {
  return render(WallpaperMarketSection, {
    searchExpanded,
    onApplyBackground: onApply,
    onSearchExpandedChange: onSearch,
    onDetailOpenChange: withDetailListener ? onDetail : undefined
  });
}
/** 运行真实 effect，保留组件状态和依赖。
 * @returns 完成更新的元素树
 */
async function commit(): Promise<ReactElement> {
  view();
  flushEffects();
  await settle();
  view();
  flushEffects();
  await settle();
  return view();
}
/** 查找真实动作按钮。
 * @param name - 翻译键末尾
 * @returns 动作按钮
 */
function button(name: string): ReactElement<Record<string, unknown>> {
  return find(view(), (node) => node.type === 'button' && text(node).endsWith(`.${name}`));
}
/** 查找真实列表卡片。
 * @param id - 壁纸标识
 * @returns 卡片
 */
function card(id = 1): ReactElement<Record<string, unknown>> {
  return find(view(), (node) => node.type === 'button' && String(node.props.className).startsWith('settings-plugin-market-card ') && String(node.key).endsWith(`$${id}`));
}
/** 点击卡片切换本地详情。
 */
async function select(): Promise<void> {
  trigger(card(), 'onClick');
  await settle();
  await commit();
}
/** 点击真实动作并等待副作用。
 * @param name - 动作键
 */
async function click(name: string): Promise<void> {
  trigger(button(name), 'onClick');
  await settle();
  await commit();
}
beforeEach(() => {
  vi.useFakeTimers();
  resetLifecycle();
  searchExpanded = false;
  withDetailListener = true;
  onApply.mockReset();
  onSearch.mockReset();
  onDetail.mockReset();
  io.load.mockReset();
  io.load.mockResolvedValue({
    items: [item()],
    exhausted: true
  });
  io.store.mockReset();
  io.store.mockResolvedValue('integrated');
  vi.stubGlobal('window', {
    api: {
      storeRead: io.store
    },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout
  });
});
afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('Wallpaper market catalog loading, search and pagination', () => {
  it.each([{
    mode: 'standalone',
    legacy: '',
    size: 18
  }, {
    mode: 'integrated',
    legacy: '',
    size: 8
  }, {
    mode: undefined,
    legacy: 'standalone',
    size: 18
  }, {
    mode: undefined,
    legacy: 'unknown',
    size: 8
  }])('uses current and legacy window mode $mode/$legacy', async ({
    mode,
    legacy,
    size
  }) => {
    io.store.mockImplementation((key) => Promise.resolve(key === 'standalone-window-mode' ? mode : legacy));
    await commit();
    expect(io.load).toHaveBeenLastCalledWith(size);
  });
  it('falls back after both store reads reject and ignores a delayed mode response after unmount', async () => {
    io.store.mockRejectedValue(new Error('store unavailable'));
    await commit();
    expect(io.load.mock.calls[0][0]).toBe(8);
    resetLifecycle();
    const task = deferred<unknown>();
    io.store.mockReturnValue(task.promise);
    view();
    flushEffects();
    unmount();
    task.resolve('standalone');
    await settle();
    expect(io.load.mock.calls.every(([minCount]) => minCount === 8)).toBe(true);
  });
  it('loads the catalog on mount and renders titles, authors and source badges', async () => {
    io.load.mockResolvedValue({
      items: [item(), item({
        id: 2,
        source: 'picsum',
        title: 'Lorem Picsum #2',
        author: 'Alice'
      })],
      exhausted: true
    });
    await commit();
    expect(text(view())).toContain('Ocean');
    expect(text(view())).toContain('Lorem Picsum #2');
    expect(text(view())).toContain('Alice');
    expect(text(view())).toContain('settings.pluginMarket.wallpaper.sources.bing');
    expect(text(view())).toContain('settings.pluginMarket.wallpaper.sources.picsum');
  });
  it('opens and closes the local detail without network requests and notifies the listener', async () => {
    await commit();
    await select();
    expect(text(view())).toContain('Calm sea');
    expect(onDetail).toHaveBeenCalledWith(true);
    trigger(card(), 'onClick');
    await commit();
    expect(text(view())).toContain('settings.pluginMarket.wallpaper.feedback.selectHint');
    expect(onDetail).toHaveBeenLastCalledWith(false);
    withDetailListener = false;
    await commit();
  });
  it('filters the loaded catalog locally by keyword on search', async () => {
    io.load.mockResolvedValue({
      items: [item(), item({
        id: 2,
        source: 'picsum',
        title: 'Forest',
        author: 'Bob',
        description: 'Trees'
      })],
      exhausted: true
    });
    await commit();
    trigger(find(view(), (node) => node.type === 'input' && node.props.placeholder === 'settings.pluginMarket.wallpaper.searchPlaceholder'), 'onChange', {
      target: {
        value: ' forest '
      }
    });
    searchExpanded = true;
    await click('search');
    expect(text(view())).toContain('Forest');
    expect(text(view())).not.toContain('Ocean');
    trigger(find(view(), (node) => node.type === 'input' && node.props.placeholder === 'settings.pluginMarket.wallpaper.searchPlaceholder'), 'onChange', {
      target: {
        value: 'missing'
      }
    });
    await click('search');
    expect(text(view())).toContain('settings.pluginMarket.wallpaper.feedback.empty');
  });
  it('paginates with explicit exhausted snapshots and guards busy pages', async () => {
    io.load.mockResolvedValue({
      items: Array.from({
        length: 16
      }, (unused, index) => {
        void unused;
        return item({
          id: index + 1,
          title: `Wall ${index + 1}`
        });
      }),
      exhausted: true
    });
    await commit();
    expect(button('nextPage').props.disabled).toBe(false);
    await click('nextPage');
    expect(io.load).toHaveBeenLastCalledWith(16);
    expect(text(view())).toContain('Wall 9');
    expect(button('nextPage').props.disabled).toBe(true);
    const calls = io.load.mock.calls.length;
    trigger(button('nextPage'), 'onClick');
    expect(io.load).toHaveBeenCalledTimes(calls);
    await click('prevPage');
    expect(io.load).toHaveBeenLastCalledWith(8);
    expect(text(view())).toContain('Wall 1');
  });
  it('keeps the next page available while the source is not exhausted', async () => {
    io.load.mockResolvedValue({
      items: [item()],
      exhausted: false
    });
    await commit();
    expect(button('nextPage').props.disabled).toBe(false);
    await click('nextPage');
    expect(io.load).toHaveBeenCalledWith(16);
  });
  it('ignores older catalog results and preserves the newer loading ownership', async () => {
    await commit();
    const first = deferred<OpenWallpaperSnapshot>();
    const second = deferred<OpenWallpaperSnapshot>();
    io.load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    trigger(button('search'), 'onClick');
    await settle();
    trigger(button('search'), 'onClick');
    await settle();
    first.resolve({
      items: [item({
        title: 'stale'
      })],
      exhausted: true
    });
    await settle();
    expect(elements(view()).some((node) => node.type === WallpaperCardSkeletonList)).toBe(true);
    second.resolve({
      items: [item({
        title: 'fresh'
      })],
      exhausted: true
    });
    await settle();
    expect(text(view())).toContain('fresh');
    expect(text(view())).not.toContain('stale');
  });
  it('renders list failure toast and clears it with timer and cleanup', async () => {
    io.load.mockRejectedValue(new Error('offline'));
    await commit();
    expect(text(view())).toContain('settings.pluginMarket.wallpaper.feedback.loadFailed');
    await vi.advanceTimersByTimeAsync(1800);
    await commit();
    expect(text(view())).not.toContain('settings.pluginMarket.wallpaper.feedback.loadFailed');
    io.load.mockRejectedValueOnce(new Error('offline'));
    await click('search');
    expect(text(view())).toContain('settings.pluginMarket.wallpaper.feedback.loadFailed');
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('resets pagination when the keyword no longer matches after loading more', async () => {
    io.load.mockResolvedValueOnce({
      items: [item()],
      exhausted: false
    }).mockResolvedValue({
      items: [item(), item({
        id: 2,
        title: 'Forest'
      })],
      exhausted: true
    });
    await commit();
    trigger(find(view(), (node) => node.type === 'input' && node.props.placeholder === 'settings.pluginMarket.wallpaper.searchPlaceholder'), 'onChange', {
      target: {
        value: 'forest'
      }
    });
    await click('search');
    expect(text(view())).toContain('Forest');
    expect(text(view())).not.toContain('Ocean');
  });
});
describe('Wallpaper market actions and rendering', () => {
  it('applies the selected wallpaper as image background and reports success', async () => {
    await commit();
    await select();
    await click('apply');
    expect(onApply).toHaveBeenCalledWith('https://asset/original', {
      type: 'image'
    });
    expect(text(view())).toContain('settings.pluginMarket.wallpaper.feedback.applySuccess');
    expect(button('apply').props.disabled).toBe(false);
  });
  it('does not apply without a selection and keeps the hint visible', async () => {
    await commit();
    expect(elements(view()).some((node) => node.type === 'button' && text(node).endsWith('.apply'))).toBe(false);
    expect(text(view())).toContain('settings.pluginMarket.wallpaper.feedback.selectHint');
  });
  it('toggles the selected card closed and applies thumbnail preview fallbacks', async () => {
    io.load.mockResolvedValue({
      items: [item({
        thumbUrl: '',
        previewUrl: 'https://asset/1920',
        originalUrl: 'https://asset/original',
        author: '',
        description: ''
      })],
      exhausted: true
    });
    await commit();
    await select();
    expect(elements(view()).filter((node) => node.props.className === 'settings-plugin-market-detail-img')).toHaveLength(1);
    expect(text(view())).toContain('-');
    trigger(card(), 'onClick');
    await commit();
    expect(onDetail).toHaveBeenLastCalledWith(false);
    onApply.mockClear();
    await click('search');
    expect(onApply).not.toHaveBeenCalled();
  });
});
