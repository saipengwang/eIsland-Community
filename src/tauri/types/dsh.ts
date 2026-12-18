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
 * @file dsh.ts
 * @description DeepSeek Harness（DSH）CLI 监控类型。
 * @author 鸡哥
 */

import type { ClaudeCodeHookMutationResult, ClaudeCodeStatusSnapshot } from './claudeCode';

/** DSH 监控快照，结构与 Claude Code 快照一致 */
export type DshStatusSnapshot = ClaudeCodeStatusSnapshot;
/** DSH 监控开关变更结果 */
export type DshMonitorMutationResult = ClaudeCodeHookMutationResult;
