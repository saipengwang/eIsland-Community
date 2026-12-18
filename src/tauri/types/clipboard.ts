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
 * @file clipboard.ts
 * @description 剪贴板与外部 Agent 事件相关类型定义
 * @author 鸡哥
 */

/** 剪贴板 URL 检测结果 */
export interface ClipboardUrlsDetectedData {
  urls: string[];
  title: string;
}

/** 外部 Agent 事件数据 */
export interface ExternalAgentData {
  agentNames: string[];
}

/** 微信 / QQ 消息上岛事件数据 */
export interface ImMessageData {
  /** 消息来源应用标识：wechat 微信 / qq QQ */
  appId: 'wechat' | 'qq';
  /** 系统通知中的应用显示名；微信标题轮询通道为空串 */
  title: string;
  /** Toast 通知提取到的文本行（发送者与消息摘要）；微信标题轮询通道为空数组 */
  lines: string[];
  /** 标题轮询检测到的未读增量（仅微信标题轮询通道携带） */
  unreadCount?: number;
}
