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
 * @file realtimeStt.ts
 * @description 实时语音识别引擎工厂：按配置在官方中转、本地离线与
 *              腾讯云直连三种实现间分发，对外保持 RealtimeSttSession
 *              统一契约不变。
 * @author 鸡哥
 */

import { startLocalRealtimeStt } from './localRealtimeStt';
import startTencentDirectStt from './tencentDirectStt';
import type { RealtimeSttEvent, RealtimeSttEventType, RealtimeSttSession, StartRealtimeSttRequest } from './types';
import type { SttEngine } from './types/realtimeSttEngine';

export type { RealtimeSttEvent, RealtimeSttEventType, RealtimeSttSession, StartRealtimeSttRequest, SttEngine };

/**
 * 按引擎配置启动实时语音识别会话。
 * @param request - 启动请求（engine 决定分发目标，缺省为本地离线）
 * @returns 可推送 PCM 音频帧并停止的识别会话
 * @throws 引擎前置条件不满足（模型未下载 / 凭据缺失）或连接失败。
 */
export async function startRealtimeStt(request: StartRealtimeSttRequest): Promise<RealtimeSttSession> {
  const engine: SttEngine = request.engine || 'local';
  if (engine === 'tencent-direct') {
    return startTencentDirectStt(request);
  }
  return startLocalRealtimeStt(request);
}
