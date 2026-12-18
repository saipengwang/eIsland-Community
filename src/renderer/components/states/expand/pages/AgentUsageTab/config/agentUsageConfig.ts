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
 * @file agentUsageConfig.ts
 * @description Expanded Agent 用量 Tab 的刷新节奏、骨架来源、明细分类与来源图标映射。
 * @author 鸡哥
 */

import { AgentIcon } from '../../../../../../utils/SvgIcon';
import type { AgentUsageProviderId, AgentUsageTokens } from '../../../../../../../tauri/types/agentUsage';

export const REFRESH_INTERVAL_MS = 60_000;
export const START_FETCH_DELAY_MS = 200;

/** 首次加载时骨架卡片对应的来源 */
export const SKELETON_PROVIDERS: AgentUsageProviderId[] = ['claude', 'codex'];

/** 卡片明细行展示的 token 分类，骨架屏按同一顺序占位 */
export const TOKEN_BREAKDOWN_KEYS: readonly (keyof Omit<AgentUsageTokens, 'total'>)[] = ['input', 'output', 'cacheRead', 'cacheWrite'];

/** 来源对应的品牌图标。 */
export const AGENT_USAGE_PROVIDER_ICONS: Record<AgentUsageProviderId, string> = {
  claude: AgentIcon.CLAUDE,
  codex: AgentIcon.CODEX,
};

/** DeepSeek 余额错误码到 i18n 键的映射。 */
export const DEEPSEEK_ERROR_KEYS: Record<string, string> = {
  DEEPSEEK_KEY_MISSING: 'expanded.agentUsage.deepseek.errors.keyMissing',
  DEEPSEEK_UNAUTHORIZED: 'expanded.agentUsage.deepseek.errors.unauthorized',
  DEEPSEEK_RATE_LIMITED: 'expanded.agentUsage.deepseek.errors.rateLimited',
  DEEPSEEK_NETWORK_ERROR: 'expanded.agentUsage.deepseek.errors.network',
  DEEPSEEK_INVALID_RESPONSE: 'expanded.agentUsage.deepseek.errors.invalidResponse',
  DEEPSEEK_HTTP_ERROR: 'expanded.agentUsage.deepseek.errors.http',
};

/** 未识别错误码的兜底文案键。 */
export const DEEPSEEK_UNKNOWN_ERROR_KEY = 'expanded.agentUsage.deepseek.errors.unknown';

/** MiMo 余额错误码到 i18n 键的映射。 */
export const MIMO_ERROR_KEYS: Record<string, string> = {
  MIMO_KEY_MISSING: 'expanded.agentUsage.mimo.errors.keyMissing',
  MIMO_UNAUTHORIZED: 'expanded.agentUsage.mimo.errors.unauthorized',
  MIMO_RATE_LIMITED: 'expanded.agentUsage.mimo.errors.rateLimited',
  MIMO_NETWORK_ERROR: 'expanded.agentUsage.mimo.errors.network',
  MIMO_INVALID_RESPONSE: 'expanded.agentUsage.mimo.errors.invalidResponse',
  MIMO_HTTP_ERROR: 'expanded.agentUsage.mimo.errors.http',
};

/** MiMo 未识别错误码的兜底文案键。 */
export const MIMO_UNKNOWN_ERROR_KEY = 'expanded.agentUsage.mimo.errors.unknown';
