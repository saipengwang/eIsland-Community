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
 * @file wallpaperMarketSection.test.ts
 * @description WallpaperMarketSection 实际渲染分支、事件与边界输入测试（开源图库聚合数据源）。
 * @author 鸡哥
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WallpaperMarketSection from '../wallpaperMarketSection';
import { WallpaperCardSkeletonList } from '../wallpaperCardSkeleton';
import { elements, findElement, invoke, resetState, rewindState, textContent } from '../../../../../../../test/elementHarness';
import type * as OpenWallpaperApi from '../../../../../../../../api/wallpaper/openWallpaperApi';
import type { OpenWallpaperItem } from '../../../../../../../../api/wallpaper/openWallpaperApi';
const api = vi.hoisted(() => ({
  loadOpenWallpapersUpTo: vi.fn<(minCount: number) => Promise<OpenWallpaperApi.OpenWallpaperSnapshot>>(),
}));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  ...(await import('../../../../../../../test/elementHarness')).hookMocks,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en-US', language: 'en-US', changeLanguage: vi.fn(() => Promise.resolve()) } }) }));
vi.mock('../../../../../../../../api/wallpaper/openWallpaperApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../../../../api/wallpaper/openWallpaperApi')>()),
  loadOpenWallpapersUpTo: api.loadOpenWallpapersUpTo,
}));
const wallpaper: OpenWallpaperItem = {
  id: 1,
  source: 'bing',
  title: 'Ocean',
  author: 'Bing',
  description: 'Calm sea',
  thumbUrl: 'https://example.com/small.jpg',
  previewUrl: 'https://example.com/large.jpg',
  originalUrl: 'https://example.com/original.jpg',
};
const picsumWallpaper: OpenWallpaperItem = {
  ...wallpaper,
  id: 42,
  source: 'picsum',
  title: 'Lorem Picsum #42',
  author: 'Alice',
  description: '1920×1080',
};
/** 注入组件初始状态：pageSize / catalog / exhausted / list / selected / loading / keyword / page / message / applying。
 * @param fields - 需要覆盖的初始状态字段
 * @param fields.list - 当前页壁纸列表
 * @param fields.catalog - 已加载的全部壁纸目录
 * @param fields.exhausted - 是否已加载完全部壁纸
 * @param fields.selected - 当前选中的壁纸
 * @param fields.loading - 是否处于加载中
 * @param fields.keyword - 搜索关键词
 * @param fields.page - 当前页码
 * @param fields.message - 反馈消息（成功或错误）
 * @param fields.applying - 是否正在应用壁纸
 */
function stateWith(fields: {
  list?: OpenWallpaperItem[];
  catalog?: OpenWallpaperItem[];
  exhausted?: boolean;
  selected?: OpenWallpaperItem | null;
  loading?: boolean;
  keyword?: string;
  page?: number;
  message?: { type: 'success' | 'error'; text: string } | null;
  applying?: boolean;
}): void {
  const catalog = fields.catalog ?? fields.list ?? [];
  resetState([
    8,
    catalog,
    fields.exhausted ?? true,
    fields.list ?? catalog,
    fields.selected ?? null,
    fields.loading ?? false,
    fields.keyword ?? '',
    fields.page ?? 1,
    fields.message ?? null,
    fields.applying ?? false,
  ]);
}
beforeEach(() => {
  vi.clearAllMocks();
  api.loadOpenWallpapersUpTo.mockReset();
  api.loadOpenWallpapersUpTo.mockResolvedValue({ items: [], exhausted: true });
  resetState();
});
afterEach(() => { vi.unstubAllGlobals(); });
describe('WallpaperMarketSection', () => {
  it('shows empty list and guards pagination on the first page', () => {
    stateWith({ list: [], catalog: [], exhausted: true });
    const tree = WallpaperMarketSection({ onApplyBackground: vi.fn(), searchExpanded: false, onSearchExpandedChange: vi.fn() });
    expect(textContent(tree)).toContain('settings.pluginMarket.wallpaper.feedback.empty');
    expect(findElement(tree, (n) => n.type === 'button' && textContent(n) === 'settings.pluginMarket.wallpaper.actions.prevPage').props.disabled).toBe(true);
    expect(findElement(tree, (n) => n.type === 'button' && textContent(n) === 'settings.pluginMarket.wallpaper.actions.nextPage').props.disabled).toBe(true);
  });
  it('renders skeleton list while loading', () => {
    stateWith({ list: [], catalog: [], exhausted: true, loading: true });
    const tree = WallpaperMarketSection({ onApplyBackground: vi.fn(), searchExpanded: false, onSearchExpandedChange: vi.fn() });
    expect(elements(tree).some((n) => n.type === WallpaperCardSkeletonList)).toBe(true);
    expect(textContent(tree)).not.toContain('settings.pluginMarket.wallpaper.feedback.empty');
  });
  it('renders cards with source badges and opens local detail on click', () => {
    stateWith({ list: [wallpaper, picsumWallpaper], catalog: [wallpaper, picsumWallpaper], exhausted: true });
    const props = { onApplyBackground: vi.fn(), searchExpanded: true, onSearchExpandedChange: vi.fn(), onDetailOpenChange: vi.fn() };
    let tree = WallpaperMarketSection(props);
    expect(textContent(tree)).toContain('Ocean');
    expect(textContent(tree)).toContain('Lorem Picsum #42');
    expect(textContent(tree)).toContain('settings.pluginMarket.wallpaper.sources.bing');
    expect(textContent(tree)).toContain('settings.pluginMarket.wallpaper.sources.picsum');
    const card = findElement(tree, (n) => n.type === 'button' && textContent(n).includes('Ocean'));
    invoke(card, 'onClick');
    rewindState();
    tree = WallpaperMarketSection(props);
    expect(textContent(tree)).toContain('settings.pluginMarket.wallpaper.meta.author');
    expect(textContent(tree)).toContain('settings.pluginMarket.wallpaper.meta.source');
    expect(textContent(tree)).toContain('Calm sea');
    // 再次点击同一卡片收起详情
    invoke(findElement(tree, (n) => n.type === 'button' && textContent(n).includes('Ocean')), 'onClick');
    rewindState();
    tree = WallpaperMarketSection(props);
    expect(textContent(tree)).toContain('settings.pluginMarket.wallpaper.feedback.selectHint');
  });
  it('applies the selected wallpaper as image background and reports success', () => {
    stateWith({ list: [wallpaper], catalog: [wallpaper], exhausted: true, selected: wallpaper });
    const props = { onApplyBackground: vi.fn(), searchExpanded: false, onSearchExpandedChange: vi.fn() };
    let tree = WallpaperMarketSection(props);
    invoke(findElement(tree, (n) => n.type === 'button' && textContent(n) === 'settings.pluginMarket.wallpaper.actions.apply'), 'onClick');
    expect(props.onApplyBackground).toHaveBeenCalledWith('https://example.com/original.jpg', { type: 'image' });
    rewindState();
    tree = WallpaperMarketSection(props);
    expect(textContent(tree)).toContain('settings.pluginMarket.wallpaper.feedback.applySuccess');
  });
  it('renders keyword value and error message injected from state', () => {
    stateWith({ list: [wallpaper], catalog: [wallpaper], exhausted: true, keyword: 'ocean', message: { type: 'error', text: 'boom' } });
    const tree = WallpaperMarketSection({ onApplyBackground: vi.fn(), searchExpanded: true, onSearchExpandedChange: vi.fn() });
    expect(findElement(tree, (n) => n.type === 'input').props.value).toBe('ocean');
    expect(textContent(tree)).toContain('boom');
    expect(textContent(tree)).toContain('Ocean');
  });
  it('triggers a local catalog reload on search and pagination clicks', async () => {
    // 数据源未穷尽且条目足够一页时，搜索加载第一页、翻页加载下一页的聚合目录
    api.loadOpenWallpapersUpTo.mockResolvedValue({
      items: Array.from({ length: 8 }, (unused, index) => {
        void unused;
        return { ...wallpaper, id: index + 1 };
      }),
      exhausted: false,
    });
    stateWith({ list: [wallpaper], catalog: [wallpaper], exhausted: false });
    const tree = WallpaperMarketSection({ onApplyBackground: vi.fn(), searchExpanded: true, onSearchExpandedChange: vi.fn() });
    invoke(findElement(tree, (n) => n.type === 'button' && textContent(n) === 'settings.pluginMarket.wallpaper.actions.search'), 'onClick');
    await vi.waitFor(() => { expect(api.loadOpenWallpapersUpTo).toHaveBeenCalledWith(8); });
    // 等待加载收尾（setLoading 复位）后再触发翻页
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    rewindState();
    const nextTree = WallpaperMarketSection({ onApplyBackground: vi.fn(), searchExpanded: true, onSearchExpandedChange: vi.fn() });
    invoke(findElement(nextTree, (n) => n.type === 'button' && textContent(n) === 'settings.pluginMarket.wallpaper.actions.nextPage'), 'onClick');
    await vi.waitFor(() => { expect(api.loadOpenWallpapersUpTo).toHaveBeenCalledWith(16); });
  });
});
