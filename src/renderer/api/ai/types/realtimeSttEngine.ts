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
 * @file realtimeSttEngine.ts
 * @description 实时语音识别引擎与凭据类型定义
 * @author 鸡哥
 */

/** 实时语音识别引擎：local 本地离线 / tencent-direct 腾讯云直连 */
export type SttEngine = 'local' | 'tencent-direct';

/** 腾讯云实时语音识别直连凭据（保存在本地配置，仅透传给原生层签名） */
export interface TencentSttCredentials {
  appId: string;
  secretId: string;
  secretKey: string;
}
