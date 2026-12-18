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
 * @file openWallpaperApi.test.ts
 * @description 开源壁纸聚合数据源（Bing + Lorem Picsum）映射、增量加载与过滤测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  filterOpenWallpapers,
  loadOpenWallpapersUpTo,
  resetOpenWallpaperCatalog,
  type OpenWallpaperItem,
} from '../openWallpaperApi';

const netFetch = vi.hoisted(() => vi.fn<(url: string, options?: unknown) => Promise<{ ok: boolean; status: number; body: string }>>());
/** 构造 netFetch 成功响应。
 * @param data - 响应数据
 * @returns 响应结果
 */
function response(data: unknown): { ok: boolean; status: number; body: string } {
  return { ok: true, status: 200, body: JSON.stringify(data) };
}
/** 构造 Bing 归档响应。
 * @param count - 图片数量
 * @returns 响应结果
 */
function bingResponse(count = 2): { ok: boolean; status: number; body: string } {
  return response({
    images: Array.from({ length: count }, (unused, index) => {
      void unused;
      return {
        title: `Bing Title ${index}`,
        urlbase: `/th?id=OHR.Bing${index}`,
        copyright: `Copyright ${index}`,
      };
    }),
  });
}
/** 构造 Picsum 列表响应。
 * @param count - 条目数量
 * @param page - 页码
 * @returns 响应结果
 */
function picsumResponse(count: number, page = 1): { ok: boolean; status: number; body: string } {
  return response(Array.from({ length: count }, (unused, index) => {
    void unused;
    const id = (page - 1) * 30 + index + 1;
    return {
      id,
      author: `Author ${id}`,
      width: 1920,
      height: 1080,
      download_url: `https://picsum.photos/download/${id}`,
    };
  }));
}
beforeEach(() => {
  netFetch.mockReset();
  resetOpenWallpaperCatalog();
  vi.stubGlobal('window', { api: { netFetch } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetOpenWallpaperCatalog();
});
describe('loadOpenWallpapersUpTo', () => {
  it('聚合 Bing 与 Picsum 并映射缩略图、预览与原图地址', async () => {
    netFetch.mockImplementation((url) => Promise.resolve(url.includes('HPImageArchive') ? bingResponse(1) : picsumResponse(1)));
    const snapshot = await loadOpenWallpapersUpTo(2);
    expect(snapshot.items).toHaveLength(2);
    const bing = snapshot.items[0];
    expect(bing.source).toBe('bing');
    expect(bing.title).toBe('Bing Title 0');
    expect(bing.description).toBe('Copyright 0');
    expect(bing.thumbUrl).toBe('https://cn.bing.com/th?id=OHR.Bing0_640x360.jpg');
    expect(bing.originalUrl).toBe('https://cn.bing.com/th?id=OHR.Bing0_1920x1080.jpg');
    const picsum = snapshot.items[1];
    expect(picsum.source).toBe('picsum');
    expect(picsum.author).toBe('Author 1');
    expect(picsum.thumbUrl).toBe('https://picsum.photos/id/1/640/360');
    expect(picsum.previewUrl).toBe('https://picsum.photos/id/1/1920/1080');
    expect(picsum.originalUrl).toBe('https://picsum.photos/download/1');
    // Picsum 返回不足一页视为穷尽
    expect(snapshot.exhausted).toBe(true);
  });
  it('Bing 源失败时跳过并继续加载 Picsum', async () => {
    netFetch.mockImplementation((url) => Promise.resolve(url.includes('HPImageArchive')
      ? { ok: false, status: 503, body: '' }
      : picsumResponse(1)));
    const snapshot = await loadOpenWallpapersUpTo(1);
    expect(snapshot.items).toHaveLength(1);
    expect(snapshot.items[0].source).toBe('picsum');
    expect(snapshot.exhausted).toBe(true);
  });
  it('Picsum 满页时未穷尽，按需加载下一页', async () => {
    netFetch.mockImplementation((url) => Promise.resolve(url.includes('HPImageArchive')
      ? bingResponse(1)
      : picsumResponse(url.includes('page=2') ? 5 : 30, url.includes('page=2') ? 2 : 1)));
    const first = await loadOpenWallpapersUpTo(2);
    expect(first.items).toHaveLength(31);
    expect(first.exhausted).toBe(false);
    const second = await loadOpenWallpapersUpTo(36);
    expect(second.items).toHaveLength(36);
    expect(second.exhausted).toBe(true);
    expect(netFetch).toHaveBeenCalledWith('https://picsum.photos/v2/list?page=2&limit=30', { method: 'GET', timeoutMs: 15000 });
  });
  it('Picsum 请求失败时向上抛出加载错误', async () => {
    netFetch.mockImplementation((url) => Promise.resolve(url.includes('HPImageArchive')
      ? bingResponse(1)
      : { ok: false, status: 500, body: '' }));
    await expect(loadOpenWallpapersUpTo(2)).rejects.toThrow('HTTP 500');
  });
});
describe('filterOpenWallpapers', () => {
  const items: OpenWallpaperItem[] = [
    {
      id: 1,
      source: 'bing',
      title: 'Ocean Sunset',
      author: 'Bing',
      description: 'Copyright sea',
      thumbUrl: '',
      previewUrl: '',
      originalUrl: '',
    },
    {
      id: 2,
      source: 'picsum',
      title: 'Lorem Picsum #2',
      author: 'Alice',
      description: '1920×1080',
      thumbUrl: '',
      previewUrl: '',
      originalUrl: '',
    },
  ];
  it('空关键词返回全部条目', () => {
    expect(filterOpenWallpapers(items, '  ')).toHaveLength(2);
  });
  it('按标题、作者和描述匹配且忽略大小写', () => {
    expect(filterOpenWallpapers(items, 'ocean').map((entry) => entry.id)).toEqual([1]);
    expect(filterOpenWallpapers(items, 'alice').map((entry) => entry.id)).toEqual([2]);
    expect(filterOpenWallpapers(items, '1920').map((entry) => entry.id)).toEqual([2]);
    expect(filterOpenWallpapers(items, 'missing')).toHaveLength(0);
  });
});
