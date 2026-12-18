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
 * @file openWallpaperApi.ts
 * @description 开源壁纸聚合数据源（Bing 每日壁纸 + Lorem Picsum 图库），通过 netFetch 代理请求并按需增量加载。
 * @author 鸡哥
 */

/** 壁纸来源 */
export type OpenWallpaperSource = 'bing' | 'picsum';

/** 开源壁纸条目 */
export interface OpenWallpaperItem {
  /** 唯一标识 */
  id: number;
  /** 来源 */
  source: OpenWallpaperSource;
  /** 标题 */
  title: string;
  /** 作者 */
  author: string;
  /** 描述（Bing 为版权信息） */
  description: string;
  /** 缩略图 URL */
  thumbUrl: string;
  /** 预览图 URL */
  previewUrl: string;
  /** 原图 URL（应用为背景使用） */
  originalUrl: string;
}

/** 聚合目录快照 */
export interface OpenWallpaperSnapshot {
  /** 已加载的全部条目 */
  items: OpenWallpaperItem[];
  /** 数据源是否已加载穷尽 */
  exhausted: boolean;
}

const BING_ARCHIVE_URL = 'https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8';
const BING_HOST = 'https://cn.bing.com';
const PICSUM_LIST_URL = 'https://picsum.photos/v2/list';
const PICSUM_PAGE_SIZE = 30;
const BING_ID_BASE = 1000000;
const NET_TIMEOUT_MS = 15000;

let bingLoaded = false;
let picsumLoadedPages = 0;
let picsumExhausted = false;
const catalog: OpenWallpaperItem[] = [];
let chain: Promise<unknown> = Promise.resolve();

/**
 * 通过 netFetch 代理请求并解析 JSON。
 * @param url - 请求地址。
 * @returns 解析后的 JSON 数据。
 */
async function fetchJson(url: string): Promise<unknown> {
  const resp = await window.api.netFetch(url, { method: 'GET', timeoutMs: NET_TIMEOUT_MS });
  if (!resp || !resp.ok) {
    throw new Error(`HTTP ${resp?.status ?? -1}`);
  }
  return JSON.parse(resp.body) as unknown;
}

/**
 * 加载 Bing 最近 8 天每日壁纸；失败时跳过不影响其他来源。
 * @returns 无返回值。
 */
async function loadBing(): Promise<void> {
  try {
    const data = await fetchJson(BING_ARCHIVE_URL) as { images?: Array<Record<string, string>> };
    const images = Array.isArray(data?.images) ? data.images : [];
    images.forEach((image, index) => {
      const urlbase = typeof image.urlbase === 'string' ? image.urlbase : '';
      if (!urlbase) return;
      const copyright = typeof image.copyright === 'string' ? image.copyright : '';
      catalog.push({
        id: BING_ID_BASE + index,
        source: 'bing',
        title: (typeof image.title === 'string' && image.title) || copyright || 'Bing Wallpaper',
        author: 'Bing',
        description: copyright,
        thumbUrl: `${BING_HOST}${urlbase}_640x360.jpg`,
        previewUrl: `${BING_HOST}${urlbase}_1920x1080.jpg`,
        originalUrl: `${BING_HOST}${urlbase}_1920x1080.jpg`,
      });
    });
  } catch {
    // Bing 源失败时跳过，剩余来源继续加载
  } finally {
    bingLoaded = true;
  }
}

/**
 * 加载下一页 Lorem Picsum 图库列表。
 * @returns 无返回值。
 */
async function loadPicsumPage(): Promise<void> {
  const page = picsumLoadedPages + 1;
  const data = await fetchJson(`${PICSUM_LIST_URL}?page=${page}&limit=${PICSUM_PAGE_SIZE}`) as Array<Record<string, unknown>>;
  const rows = Array.isArray(data) ? data : [];
  rows.forEach((row) => {
    const id = Number(row.id);
    if (!Number.isFinite(id)) return;
    const author = typeof row.author === 'string' ? row.author : '';
    catalog.push({
      id,
      author,
      source: 'picsum',
      title: `Lorem Picsum #${id}`,
      description: typeof row.width === 'number' && typeof row.height === 'number' ? `${row.width}×${row.height}` : '',
      thumbUrl: `https://picsum.photos/id/${id}/640/360`,
      previewUrl: `https://picsum.photos/id/${id}/1920/1080`,
      originalUrl: typeof row.download_url === 'string' && row.download_url ? row.download_url : `https://picsum.photos/id/${id}/1920/1080`,
    });
  });
  picsumLoadedPages = page;
  if (rows.length < PICSUM_PAGE_SIZE) {
    picsumExhausted = true;
  }
}

/**
 * 增量加载聚合目录，直到条目数达到 minCount 或数据源穷尽。
 * @param minCount - 期望的最少条目数。
 * @returns 当前聚合目录快照。
 */
export function loadOpenWallpapersUpTo(minCount: number): Promise<OpenWallpaperSnapshot> {
  const task = chain.then(async () => {
    if (!bingLoaded) {
      await loadBing();
    }
    while (catalog.length < minCount && !picsumExhausted) {
      await loadPicsumPage();
    }
    return { items: [...catalog], exhausted: picsumExhausted };
  });
  chain = task.catch(() => undefined);
  return task;
}

/**
 * 按关键词过滤壁纸条目（匹配标题、作者、描述）。
 * @param items - 壁纸条目列表。
 * @param keyword - 搜索关键词。
 * @returns 过滤后的条目列表。
 */
export function filterOpenWallpapers(items: OpenWallpaperItem[], keyword: string): OpenWallpaperItem[] {
  const key = keyword.trim().toLowerCase();
  if (!key) return items;
  return items.filter((item) => [item.title, item.author, item.description].some((field) => field.toLowerCase().includes(key)));
}

/**
 * 重置聚合目录缓存（供测试使用）。
 * @returns 无返回值。
 */
export function resetOpenWallpaperCatalog(): void {
  bingLoaded = false;
  picsumLoadedPages = 0;
  picsumExhausted = false;
  catalog.length = 0;
  chain = Promise.resolve();
}
