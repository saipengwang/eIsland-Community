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
 * @file stt.ts
 * @description 原生实时语音识别（STT）相关类型定义
 * @author 鸡哥
 */

/** 本地语音模型状态 */
export interface SttModelState {
  /** missing 未下载 / downloading 下载中 / ready 已就绪 / error 失败 */
  phase: 'missing' | 'downloading' | 'ready' | 'error';
  /** 下载进度（0-100） */
  progress: number;
  /** 失败原因（phase 为 error 时非空） */
  message: string;
}

/** 腾讯云实时语音识别直连会话启动参数 */
export interface SttTencentStartRequest {
  /** 腾讯云账号 APPID */
  appId: string;
  /** API 密钥 SecretId */
  secretId: string;
  /** API 密钥 SecretKey */
  secretKey: string;
  /** 识别语言（zh-CN / en-US），缺省中文 */
  language?: string;
}

/** 原生语音识别事件（模型状态事件与会话识别事件共用结构） */
export interface SttEvent {
  type: 'partial' | 'final' | 'error' | 'ready' | 'closed';
  text: string;
}

/** 模型状态事件载荷（stt:model:event） */
export interface SttModelEventData {
  phase: SttModelState['phase'];
  progress: number;
  message: string;
}
