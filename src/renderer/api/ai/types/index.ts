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
 * @file index.ts
 * @description AI 模块类型定义导出
 * @author 鸡哥
 */

export type { MihtnelisAgentStreamEvent, MihtnelisAgentStreamEventType } from './mihtnelisAgentStreamEvent';
export type { ResolveMihtnelisWebAccessRequest } from './resolveMihtnelisWebAccessRequest';
export type { ResolveMihtnelisLocalToolAccessRequest } from './resolveMihtnelisLocalToolAccessRequest';
export type { ResolveMihtnelisLocalToolRequest } from './resolveMihtnelisLocalToolRequest';
export type { MihtnelisAgentStreamRequest } from './mihtnelisAgentStreamRequest';
export type { FetchAgentPromptRequest } from './fetchAgentPromptRequest';
export type { FetchAgentPromptResponse } from './fetchAgentPromptResponse';
export type { CustomDirectAgentRequest } from './customDirectAgentRequest';
export type { OllamaLocalAgentRequest } from './ollamaLocalAgentRequest';
export type { RealtimeSttEvent, RealtimeSttEventType } from './realtimeSttEvent';
export type { RealtimeSttSession } from './realtimeSttSession';
export type { StartRealtimeSttRequest } from './startRealtimeSttRequest';
export type { SttEngine, TencentSttCredentials } from './realtimeSttEngine';
