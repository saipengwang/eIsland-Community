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
 * @file CliStateActions.tsx
 * @description CLI 状态右侧标签：仅展示当前上岛的提供方（切换入口保留在完整面板内）。
 * @author 鸡哥
 */

import { useTranslation } from 'react-i18next';
import type { ReactElement } from 'react';
import type { CliProvider } from '../../../../store/types';
import type { CliStateActionsProps } from '../types/cliTypes';

/** 提供方标签的兜底显示名（i18n 缺失时使用）。 */
const PROVIDER_FALLBACK_NAMES: Record<CliProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  trae: 'Trae',
  dsh: 'DeepSeek',
  qoder: 'Qoder',
};

/**
 * 渲染当前提供方标签。
 * @param props - 组件入参
 * @param props.provider - 当前提供方
 * @returns 提供方标签
 */
export default function CliStateActions({ provider }: CliStateActionsProps): ReactElement {
  const { t } = useTranslation();
  return (
    <div className="cli-state-actions">
      <span className="cli-state-provider-badge">
        {t(`maxExpand.cli.provider.${provider}`, { defaultValue: PROVIDER_FALLBACK_NAMES[provider] })}
      </span>
    </div>
  );
}
