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
 * @file VideoSettingsSection.tsx
 * @description 设置页面 - 视频设置区块（视频播放器白名单，状态自包含）
 * @author 鸡哥
 */

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeVideoWhitelist, useSettingsVideo } from '../../hooks/useSettingsVideo';
import type { ReactElement } from 'react';

/**
 * 渲染视频设置区块
 * @returns 视频设置区域
 */
export default function VideoSettingsSection(): ReactElement {
  const { t } = useTranslation();
  const {
    whitelist,
    setWhitelist,
    whitelistInputError,
    setWhitelistInputError,
    whitelistDraft,
    setWhitelistDraft,
    detecting,
    detectedSources,
    islandEnabled,
    setIslandEnabled,
    handleDetectProcesses,
    handleAddWhitelist,
  } = useSettingsVideo({ t });

  useEffect(() => {
    window.api.videoWhitelistGet().then((list) => {
      setWhitelist(normalizeVideoWhitelist(list));
    }).catch(() => {});
    window.api.videoIslandEnabledGet().then(setIslandEnabled).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在挂载时加载一次白名单与开关
  }, []);

  return (
    <div className="max-expand-settings-section">
      <div className="max-expand-settings-title settings-app-title-line">
        <span>{t('settings.labels.video', { defaultValue: '视频设置' })}</span>
        <span className="settings-app-title-sub">- {t('settings.videoPages.whitelist', { defaultValue: '白名单' })}</span>
      </div>

      <div className="settings-app-pages-layout settings-music-pages-layout">
        <div className="settings-app-page-main">
          <div className="settings-cards">

            <div className="settings-card">
              <div className="settings-card-header">
                <div className="settings-card-title">{t('settings.video.islandEnabledTitle', { defaultValue: '视频上岛' })}</div>
                <div className="settings-card-subtitle">{t('settings.video.islandEnabledHint', { defaultValue: '关闭后播放视频时不再自动上岛显示' })}</div>
              </div>
              <div className="settings-card-inline-row">
                <label className="settings-card-check">
                  <input type="checkbox"
                    checked={islandEnabled}
                    onChange={(e) => {
                      setIslandEnabled(e.target.checked);
                      window.api.videoIslandEnabledSet(e.target.checked).catch(() => {});
                      window.dispatchEvent(new CustomEvent('island:setting-changed', { detail: { channel: 'video:island-enabled', value: e.target.checked } }));
                    }}
                  />
                  {t('settings.video.islandEnabledToggle', { defaultValue: '启用视频上岛' })}
                </label>
              </div>
            </div>

            <div className="settings-card">
              <div className="settings-card-header">
                <div className="settings-card-title">{t('settings.video.whitelist.title', { defaultValue: '视频播放器白名单' })}</div>
                <div className="settings-card-subtitle">{t('settings.video.whitelist.hint', { defaultValue: '只有白名单内的视频播放器才会触发视频上岛' })}</div>
              </div>
              <div className="settings-whitelist-list">
                {whitelist.length === 0 ? (
                  <span className="settings-hide-selected-empty">{t('settings.video.whitelist.empty', { defaultValue: '暂无已加入的视频播放器' })}</span>
                ) : whitelist.map((item: string) => (
                  <div className="settings-whitelist-item" key={item}>
                    <span className="settings-whitelist-name">{item}</span>
                    <button className="settings-whitelist-remove"
                      type="button"
                      title={t('settings.common.remove', { defaultValue: '移除' })}
                      onClick={() => {
                        const next = normalizeVideoWhitelist(whitelist.filter((entry) => entry.toLowerCase() !== item.toLowerCase()));
                        setWhitelist(next);
                        window.api.videoWhitelistSet(next).catch(() => {});
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="settings-card">
              <div className="settings-card-header">
                <div className="settings-card-title">{t('settings.video.whitelist.addTitle', { defaultValue: '添加视频播放器' })}</div>
                <div className="settings-card-subtitle">{t('settings.video.whitelist.addHint', { defaultValue: '手动输入视频播放器进程名，或自动从当前播放进程中检测' })}</div>
              </div>
              <div className="settings-whitelist-add-row">
                <input className={`settings-whitelist-input${whitelistInputError ? ' error' : ''}`}
                  type="text"
                  placeholder={whitelistInputError || t('settings.video.whitelist.placeholder', { defaultValue: '输入视频播放器进程名（如 PotPlayer.exe）' })}
                  value={whitelistDraft}
                  onFocus={() => { if (whitelistInputError) setWhitelistInputError(''); }}
                  onChange={(e) => {
                    setWhitelistDraft(e.target.value);
                    if (whitelistInputError) setWhitelistInputError('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddWhitelist();
                  }}
                />
                <button className="settings-whitelist-add-btn" type="button" onClick={() => { handleAddWhitelist(); }}>{t('settings.common.add', { defaultValue: '添加' })}</button>
              </div>
              <div className="settings-whitelist-add-row" style={{ display: 'flex', alignItems: 'center' }}>
                <button className="settings-whitelist-add-btn"
                  type="button"
                  onClick={() => {
                    if (whitelistInputError) setWhitelistInputError('');
                    handleDetectProcesses().catch(() => {});
                  }}
                  disabled={detecting}
                >
                  {detecting
                    ? t('settings.video.whitelist.fetching', { defaultValue: '获取中…' })
                    : t('settings.video.whitelist.fetchSourceProcess', { defaultValue: '获取播放进程' })}
                </button>
              </div>
              {detectedSources && detectedSources.length === 0 && (
                <div className="settings-card-subtitle">{t('settings.video.whitelist.detectedEmpty', { defaultValue: '未检测到正在播放的进程，请先打开视频播放器再重试' })}</div>
              )}
              {detectedSources && detectedSources.length > 0 && (
                <div className="settings-card-subgroup">
                  <div className="settings-card-subgroup-title">{t('settings.video.whitelist.detectedTitle', { defaultValue: '当前检测到' })}</div>
                  <div className="settings-whitelist-detected-list">
                    {detectedSources.map((source) => {
                      const alreadyAdded = whitelist.some((w) => w.toLowerCase() === source.sourceAppId.toLowerCase());
                      return (
                        <div className="settings-whitelist-detected-item" key={`${source.sourceType}-${source.sourceAppId}`}>
                          {source.iconDataUrl && (
                            <img className="settings-whitelist-detected-thumb no-filter"
                              src={source.iconDataUrl}
                              alt=""
                            />
                          )}
                          <span className="settings-whitelist-detected-name">{source.sourceAppId}</span>
                          <span className="settings-whitelist-detected-badge">
                            {source.sourceType === 'smtc'
                              ? t('settings.video.whitelist.sourceSmtc', { defaultValue: '媒体会话' })
                              : t('settings.video.whitelist.sourceWindow', { defaultValue: '窗口' })}
                          </span>
                          {alreadyAdded ? (
                            <span className="settings-whitelist-detected-badge">{t('settings.video.whitelist.added', { defaultValue: '已添加' })}</span>
                          ) : (
                            <button className="settings-whitelist-add-btn"
                              type="button"
                              onClick={() => {
                                const next = normalizeVideoWhitelist([...whitelist, source.sourceAppId]);
                                setWhitelist(next);
                                window.api.videoWhitelistSet(next).catch(() => {});
                              }}
                            >
                              {t('settings.common.add', { defaultValue: '添加' })}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

          </div>
        </div>
      </div>
    </div>
  );
}
