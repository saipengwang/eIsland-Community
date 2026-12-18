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
 * @file MimoBalanceCard.tsx
 * @description Agent 用量页的小米 MiMo 余额卡片：账户可用状态、总可用余额与现金/赠金/授信明细。
 * @author 鸡哥
 */

import { MIMO_ERROR_KEYS, MIMO_UNKNOWN_ERROR_KEY } from '../config/agentUsageConfig';
import { balanceCardState, formatBalanceAmount } from '../utils/agentUsageUtils';
import { AgentIcon } from '../../../../../../utils/SvgIcon';
import type { ReactElement } from 'react';
import type { MimoBalanceCardProps } from '../types/agentUsageTypes';

/**
 * 渲染 MiMo 余额卡片；未配置 Key 时提示前往 AI 配置填写。
 * @param props - 组件参数
 * @param props.balance - 余额快照
 * @param props.loading - 是否正在查询余额
 * @param props.failed - 是否查询失败
 * @param props.keyConfigured - 模型配置中是否存在 MiMo API Key
 * @param props.t - 翻译函数
 * @returns 余额卡片
 */
export default function MimoBalanceCard({ balance, loading, failed, keyConfigured, t }: MimoBalanceCardProps): ReactElement {
  const state = balanceCardState(balance, loading, failed, keyConfigured);
  const errorKey = balance?.code ? MIMO_ERROR_KEYS[balance.code] : undefined;
  return (
    <div className="au-card au-card--mimo">
      <img className="au-card-icon" src={AgentIcon.MIMO} alt="" draggable={false} />
      <div className="au-card-head">
        <span className="au-card-dot" aria-hidden="true" />
        <span className="au-card-name">{t('expanded.agentUsage.mimo.name', { defaultValue: 'MiMo 余额' })}</span>
        {state === 'ready' && (
          <span className={`au-card-plan au-ds-state ${balance?.isAvailable ? 'au-ds-state--ok' : 'au-ds-state--bad'}`}>
            {t(balance?.isAvailable
              ? 'expanded.agentUsage.mimo.available'
              : 'expanded.agentUsage.mimo.unavailable', { defaultValue: balance?.isAvailable ? '可用' : '不可用' })}
          </span>
        )}
      </div>
      {state === 'no-key' && (
        <span className="au-card-hint">
          {t('expanded.agentUsage.mimo.noKey', { defaultValue: '在 AI 配置中保存 MiMo 模型配置后可查询余额' })}
        </span>
      )}
      {state === 'loading' && (
        <span className="au-card-hint">{t('expanded.agentUsage.mimo.loading', { defaultValue: '正在查询余额...' })}</span>
      )}
      {state === 'error' && (
        <span className="au-card-hint au-ds-error">
          {t(errorKey ?? MIMO_UNKNOWN_ERROR_KEY, { defaultValue: t('expanded.agentUsage.mimo.errors.unknown', { defaultValue: '余额查询失败' }) })}
        </span>
      )}
      {state === 'empty' && (
        <span className="au-card-hint">{t('expanded.agentUsage.mimo.noData', { defaultValue: '暂无余额数据' })}</span>
      )}
      {state === 'ready' && (
        <div className="au-ds-balances">
          {(balance?.balances ?? []).map((item) => (
            <div className="au-ds-balance" key={item.currency}>
              <span className="au-ds-total">{formatBalanceAmount(item.totalAvailable, item.currency)}</span>
              <span className="au-ds-currency">{item.currency}</span>
              <span className="au-ds-detail">
                {t('expanded.agentUsage.mimo.cash', { defaultValue: '现金 {{value}}', value: item.cash })}
                {' · '}
                {t('expanded.agentUsage.mimo.gift', { defaultValue: '赠金 {{value}}', value: item.gift })}
                {' · '}
                {t('expanded.agentUsage.mimo.credit', { defaultValue: '可用授信 {{value}}', value: item.creditAvailable })}
                {' · '}
                {t('expanded.agentUsage.mimo.frozen', { defaultValue: '冻结 {{value}}', value: item.frozen })}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
