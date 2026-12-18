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
 * @file WallpaperMarketSection.tsx
 * @description 壁纸浏览组件（开源图库聚合：Bing 每日壁纸 + Lorem Picsum）
 * @author 鸡哥
 */

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  filterOpenWallpapers,
  loadOpenWallpapersUpTo,
  type OpenWallpaperItem,
  type OpenWallpaperSource,
} from '../../../../../../../api/wallpaper/openWallpaperApi';
import { WallpaperCardSkeletonList, WallpaperCardThumb } from './wallpaperCardSkeleton';

interface WallpaperMarketSectionProps {
  onApplyBackground: (imageUrl: string, options?: { type?: 'image' | 'video' }) => void;
  searchExpanded: boolean;
  onSearchExpandedChange: (expanded: boolean | ((prev: boolean) => boolean)) => void;
  onDetailOpenChange?: (open: boolean) => void;
}

const DEFAULT_MARKET_PAGE_SIZE = 8;
const STANDALONE_MARKET_PAGE_SIZE = 18;
const STANDALONE_WINDOW_MODE_STORE_KEY = 'standalone-window-mode';
const LEGACY_COUNTDOWN_WINDOW_MODE_STORE_KEY = 'countdown-window-mode';

async function readStandaloneWindowMode(): Promise<'integrated' | 'standalone'> {
  try {
    const mode = await window.api.storeRead(STANDALONE_WINDOW_MODE_STORE_KEY);
    if (mode === 'standalone') return 'standalone';
    if (mode === 'integrated') return 'integrated';
  } catch {
    // ignore
  }
  try {
    const legacyMode = await window.api.storeRead(LEGACY_COUNTDOWN_WINDOW_MODE_STORE_KEY);
    if (legacyMode === 'standalone') return 'standalone';
  } catch {
    // ignore
  }
  return 'integrated';
}

/**
 * 壁纸市场内容区（开源图库聚合）
 * @param root0 - 组件入参。
 * @param root0.onApplyBackground - 将选中壁纸应用为背景的回调。
 * @param root0.searchExpanded - 搜索框是否处于展开状态。
 * @param root0.onDetailOpenChange - 详情面板展开状态变化时的回调。
 * @returns 壁纸市场内容区界面节点。
 */
export default function WallpaperMarketSection({ onApplyBackground, searchExpanded, onDetailOpenChange }: WallpaperMarketSectionProps) {
  const { t } = useTranslation();
  const [marketPageSize, setMarketPageSize] = useState(DEFAULT_MARKET_PAGE_SIZE);
  const [catalogItems, setCatalogItems] = useState<OpenWallpaperItem[]>([]);
  const [catalogExhausted, setCatalogExhausted] = useState(false);
  const [list, setList] = useState<OpenWallpaperItem[]>([]);
  const [selected, setSelected] = useState<OpenWallpaperItem | null>(null);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [applying, setApplying] = useState(false);
  const listRequestSeqRef = useRef(0);
  const detailOpen = Boolean(selected);

  const sourceLabel = (source: OpenWallpaperSource): string => (
    source === 'bing'
      ? t('settings.pluginMarket.wallpaper.sources.bing', { defaultValue: 'Bing 每日壁纸' })
      : t('settings.pluginMarket.wallpaper.sources.picsum', { defaultValue: 'Picsum 摄影图库' })
  );

  useEffect(() => {
    if (!message) return;
    const timerId = window.setTimeout(() => {
      setMessage(null);
    }, 1800);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [message]);

  useEffect(() => {
    let cancelled = false;
    readStandaloneWindowMode().then((mode) => {
      if (cancelled) return;
      setMarketPageSize(mode === 'standalone' ? STANDALONE_MARKET_PAGE_SIZE : DEFAULT_MARKET_PAGE_SIZE);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // 同步详情面板展开状态
  useEffect(() => {
    onDetailOpenChange?.(detailOpen);
  }, [detailOpen, onDetailOpenChange]);

  const loadList = async (targetPage: number = page): Promise<void> => {
    const requestSeq = listRequestSeqRef.current + 1;
    listRequestSeqRef.current = requestSeq;
    setLoading(true);
    try {
      let snapshot = await loadOpenWallpapersUpTo(targetPage * marketPageSize);
      // 关键词过滤后不足一页且数据源未穷尽时，继续增量加载（条目无增长时终止，避免空转）
      while (!snapshot.exhausted && filterOpenWallpapers(snapshot.items, keyword).length < targetPage * marketPageSize) {
        const previousCount = snapshot.items.length;
        snapshot = await loadOpenWallpapersUpTo(snapshot.items.length + 1);
        if (snapshot.items.length <= previousCount) break;
      }
      if (requestSeq !== listRequestSeqRef.current) {
        return;
      }
      const filtered = filterOpenWallpapers(snapshot.items, keyword);
      const start = (targetPage - 1) * marketPageSize;
      setCatalogItems(snapshot.items);
      setCatalogExhausted(snapshot.exhausted);
      setPage(targetPage);
      setList(filtered.slice(start, start + marketPageSize));
    } catch {
      if (requestSeq !== listRequestSeqRef.current) {
        return;
      }
      setMessage({ type: 'error', text: t('settings.pluginMarket.wallpaper.feedback.loadFailed', { defaultValue: '加载失败' }) });
    } finally {
      if (requestSeq === listRequestSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    loadList(1).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在挂载与分页大小变化时重新拉取列表，纳入 loadList 依赖会重复请求
  }, [marketPageSize]);

  const filteredCount = filterOpenWallpapers(catalogItems, keyword).length;
  const totalPages = Math.max(1, Math.ceil(filteredCount / marketPageSize));
  const hasNextPage = !catalogExhausted || page < totalPages;

  const handleSearch = (): void => {
    loadList(1).catch(() => {});
  };

  const handlePrevPage = (): void => {
    if (loading || page <= 1) return;
    loadList(page - 1).catch(() => {});
  };

  const handleNextPage = (): void => {
    if (loading || !hasNextPage) return;
    loadList(page + 1).catch(() => {});
  };

  const handleApply = (): void => {
    if (!selected || applying) return;
    setApplying(true);
    try {
      onApplyBackground(selected.originalUrl, { type: 'image' });
      setMessage({ type: 'success', text: t('settings.pluginMarket.wallpaper.feedback.applySuccess', { defaultValue: '已应用壁纸背景' }) });
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="settings-plugin-market-wallpaper">
      {message && (
        <div className={`settings-plugin-market-top-message settings-plugin-market-top-message--${message.type}`}>
          {message.text}
        </div>
      )}

      <div className="settings-plugin-market-layout">
        <div className="settings-plugin-market-list-panel">
          <div className={`settings-plugin-market-search-panel${searchExpanded ? ' settings-plugin-market-search-panel--open' : ''}`}>
            <div className="settings-plugin-market-search-content">
              <input className="settings-field-input"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder={t('settings.pluginMarket.wallpaper.searchPlaceholder', { defaultValue: '搜索标题/作者/描述' })}
              />
              <button className="settings-hotkey-btn" type="button" onClick={handleSearch}>
                {t('settings.pluginMarket.wallpaper.actions.search', { defaultValue: '搜索' })}
              </button>
            </div>
          </div>
          <div className="settings-plugin-market-list">
            {loading ? (
              <WallpaperCardSkeletonList count={marketPageSize} metaRows={2} />
            ) : list.length === 0 ? (
              <div className="settings-plugin-market-empty">{t('settings.pluginMarket.wallpaper.feedback.empty', { defaultValue: '暂无壁纸' })}</div>
            ) : (
              list.map((item) => (
                <button key={item.id}
                  type="button"
                  className={`settings-plugin-market-card ${selected?.id === item.id ? 'active' : ''}`}
                  onClick={() => {
                    if (selected?.id === item.id) {
                      setSelected(null);
                    } else {
                      setSelected(item);
                    }
                  }}
                >
                  <div className="settings-plugin-market-card-media">
                    {item.thumbUrl ? <WallpaperCardThumb src={item.thumbUrl} alt={item.title} /> : null}
                    <span className="settings-plugin-market-card-badge">{sourceLabel(item.source)}</span>
                  </div>
                  <div className="settings-plugin-market-card-body">
                    <div className="settings-plugin-market-card-title">{item.title}</div>
                    <div className="settings-plugin-market-card-meta settings-plugin-market-owner-row">
                      <span>{item.author}</span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
          <div className="settings-plugin-market-pagination">
            <button className="settings-hotkey-btn"
              type="button"
              onClick={handlePrevPage}
              disabled={loading || page <= 1}
            >
              {t('settings.pluginMarket.wallpaper.actions.prevPage', { defaultValue: '上一页' })}
            </button>
            <span className="settings-plugin-market-pagination-text">
              {t('settings.pluginMarket.wallpaper.pagination.page', {
                page,
                defaultValue: '第 {{page}} / {{total}} 页',
                total: totalPages,
              })}
            </span>
            <button className="settings-hotkey-btn"
              type="button"
              onClick={handleNextPage}
              disabled={loading || !hasNextPage}
            >
              {t('settings.pluginMarket.wallpaper.actions.nextPage', { defaultValue: '下一页' })}
            </button>
          </div>
        </div>

        <div className={`settings-plugin-market-detail${detailOpen ? ' settings-plugin-market-detail--open' : ''}`}>
          <div className="settings-plugin-market-detail-content-fade">

            {!selected ? (
              <div className="settings-plugin-market-empty">{t('settings.pluginMarket.wallpaper.feedback.selectHint', { defaultValue: '请选择左侧壁纸查看详情' })}</div>
            ) : (
              <div className="settings-plugin-market-detail-content">
                <div className="settings-plugin-market-detail-preview">
                  {selected.previewUrl ? (
                    <img src={selected.previewUrl} alt={selected.title} className="settings-plugin-market-detail-img" />
                  ) : null}
                </div>

                <div className="settings-plugin-market-detail-meta-panel">
                  <div className="settings-plugin-market-detail-title">{selected.title}</div>
                  <div className="settings-plugin-market-detail-meta settings-plugin-market-detail-meta-block">
                    <div className="settings-plugin-market-detail-meta-label">
                      {t('settings.pluginMarket.wallpaper.meta.author', { defaultValue: '作者' })}
                    </div>
                    <div className="settings-plugin-market-detail-meta-value">{selected.author || '-'}</div>
                  </div>
                  <div className="settings-plugin-market-detail-meta settings-plugin-market-detail-meta-block">
                    <div className="settings-plugin-market-detail-meta-label">
                      {t('settings.pluginMarket.wallpaper.meta.source', { defaultValue: '来源' })}
                    </div>
                    <div className="settings-plugin-market-detail-meta-value">{sourceLabel(selected.source)}</div>
                  </div>
                  <div className="settings-plugin-market-detail-meta settings-plugin-market-detail-meta-block">
                    <div className="settings-plugin-market-detail-meta-label">
                      {t('settings.pluginMarket.wallpaper.meta.description', { defaultValue: '描述' })}
                    </div>
                    <div className="settings-plugin-market-detail-meta-value settings-plugin-market-detail-copyright-value">
                      {selected.description || '-'}
                    </div>
                  </div>

                  <div className="settings-plugin-market-actions">
                    <button className="settings-hotkey-btn"
                      type="button"
                      onClick={handleApply}
                      disabled={applying}
                    >
                      {applying
                        ? t('settings.pluginMarket.wallpaper.actions.applying', { defaultValue: '应用中…' })
                        : t('settings.pluginMarket.wallpaper.actions.apply', { defaultValue: '应用为背景' })}
                    </button>
                  </div>

                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
