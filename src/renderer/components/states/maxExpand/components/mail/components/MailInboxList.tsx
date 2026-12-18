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
 * @file MailInboxList.tsx
 * @description 收件箱邮件列表。
 * @author 鸡哥
 */

import { formatMailDate, stopEventPropagation } from '../utils/mailUtils';
import type { KeyboardEvent, ReactElement } from 'react';
import type { MailInboxListProps } from '../types/mailTypes';

/**
 * 收件箱邮件列表，支持条目展开/收起与加载状态展示。
 * @param props - 组件入参。
 * @param props.inbox - 收件箱邮件条目列表。
 * @param props.expandedUid - 当前展开详情的邮件 UID。
 * @param props.hasSplit - 布局是否为分栏模式，决定发件人与日期的展示位置。
 * @param props.loadingInbox - 是否正在加载收件箱，列表为空时展示加载指示器。
 * @param props.onToggleItem - 展开或收起指定邮件条目的回调。
 * @param props.t - 国际化翻译函数。
 * @returns 渲染收件箱邮件列表的 React 元素。
 */
export default function MailInboxList({
  inbox,
  expandedUid,
  hasSplit,
  loadingInbox,
  onToggleItem,
  t,
}: MailInboxListProps): ReactElement {
  const handleItemKeyDown = (event: KeyboardEvent<HTMLDivElement>, uid: string): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onToggleItem(uid);
    }
  };

  return (
    <div className="settings-mail-tab-inbox-list"
      onWheel={stopEventPropagation}
    >
      {loadingInbox && inbox.length === 0 && (
        <div className="settings-mail-tab-loading">
          <div className="settings-mail-tab-loading-spinner" />
          <span>{t('mailTab.messages.loading', { defaultValue: '正在获取邮件…' })}</span>
        </div>
      )}
      {inbox.map((item) => (
        <div className={`settings-mail-tab-mail-item ${expandedUid === item.uid ? 'is-expanded' : ''}`}
          key={item.uid}
          onClick={() => onToggleItem(item.uid)}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => handleItemKeyDown(event, item.uid)}
        >
          <div className="settings-mail-tab-mail-header">
            <span className="settings-mail-tab-mail-subject" title={item.subject}>
              {item.subject || t('mailTab.fallbacks.noSubject', { defaultValue: '(无主题)' })}
            </span>
            {!hasSplit && (
              <span className="settings-mail-tab-mail-from" title={item.from}>
                {item.from || t('mailTab.fallbacks.noSender', { defaultValue: '-' })}
              </span>
            )}
          </div>
          <div className="settings-mail-tab-mail-preview" title={item.preview || item.body || ''}>
            {item.preview || item.body || '-'}
          </div>
          {hasSplit && item.date && (
            <span className="settings-mail-tab-mail-date">{formatMailDate(item.date)}</span>
          )}
        </div>
      ))}
    </div>
  );
}
