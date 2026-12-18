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
 * @file MailAccountTabs.tsx
 * @description 多账户切换标签栏。
 * @author 鸡哥
 */

import type { ReactElement } from 'react';
import type { MailAccountTabsProps } from '../types/mailTypes';

/**
 * 邮箱账户切换标签栏：多账户时渲染账户按钮列表，单账户时不渲染任何内容。
 * @param root0 - 整体入参
 * @param root0.accounts - 已配置的邮箱账户列表
 * @param root0.activeAccount - 当前激活的账户
 * @param root0.collapsed - 邮箱面板是否处于折叠状态
 * @param root0.onSwitchAccount - 切换到指定账户的回调
 * @param root0.t - 国际化翻译函数
 * @returns 多账户标签栏元素，账户数不足两个时返回 null
 */
export default function MailAccountTabs({
  accounts,
  activeAccount,
  collapsed,
  onSwitchAccount,
  t,
}: MailAccountTabsProps): ReactElement | null {
  if (accounts.length <= 1) {
    return null;
  }

  return (
    <div className={`settings-mail-tab-account-tabs ${collapsed ? 'is-collapsed' : ''}`}>
      {accounts.map((account) => (
        <button key={account.id}
          type="button"
          className={`settings-mail-tab-account-tab ${account.id === activeAccount?.id ? 'active' : ''}`}
          onClick={() => onSwitchAccount(account)}
          title={account.label || account.emailAddress}
        >
          {account.label || account.emailAddress || t('mailTab.accounts.unnamed', { defaultValue: '未命名' })}
        </button>
      ))}
    </div>
  );
}
