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
 * @description 状态组件导出
 * @author 鸡哥
 */

export { default as IdleContent } from './idle';
export { HoverContent } from './hover';
export { ExpandedContent } from './expand';
export { default as MaxExpandContent } from './maxExpand/maxExpandContent';
export { default as LyricsTranslationContent } from './lyricsTranslation/lyricsTranslationContent';
export { default as GuideContent } from './guide/guideContent';
export { default as AnnouncementContent } from './announcement/announcementContent';
export { default as AgentVoiceInputContent } from './agentVoiceInput/agentVoiceInputContent';
export { default as AgentContent } from './agent/agentContent';
export { default as SttContent } from './stt/sttContent';
export { default as CliContent } from './cli';
