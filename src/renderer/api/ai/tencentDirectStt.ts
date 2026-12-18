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
 * @file tencentDirectStt.ts
 * @description 腾讯云实时语音识别直连客户端：凭据仅透传给原生层完成
 *              HMAC-SHA1 签名与 WebSocket 连接，不经由任何中转服务器。
 * @author 鸡哥
 */

import withTimeout from './sttAsync';
import type { RealtimeSttSession } from './types/realtimeSttSession';
import type { StartRealtimeSttRequest } from './types/startRealtimeSttRequest';

/** 停止后等待收尾识别结果的时长：给服务端最后一帧识别留出回传时间 */
const FINAL_RESULT_WAIT_MS = 300;

/**
 * 将 Int16 PCM 帧编码为 base64（分块转换避免 String.fromCharCode 参数上限）。
 * @param pcm16 - 16bit 单声道音频帧。
 * @returns base64 编码字符串。
 */
function toBase64(pcm16: Int16Array): string {
  const bytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

/**
 * 启动腾讯云实时语音识别直连会话。
 * @param request - 启动请求，需携带 tencent 凭据（appId/secretId/secretKey）
 * @returns 可推送 PCM 音频帧并停止的识别会话
 * @throws 凭据缺失或原生连接失败。
 */
export default async function startTencentDirectStt(request: StartRealtimeSttRequest): Promise<RealtimeSttSession> {
  const credentials = request.tencent;
  if (!credentials?.appId?.trim() || !credentials?.secretId?.trim() || !credentials?.secretKey?.trim()) {
    throw new Error('请先在 AI 设置中填写腾讯云语音识别密钥');
  }

  const sessionId = `tencent-stt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let closed = false;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;

  let removeListener: (() => void) | null = null;
  const unsubscribe = (): void => {
    removeListener?.();
    removeListener = null;
  };

  removeListener = window.api.onSttTencentEvent(sessionId, (event) => {
    if (event.type === 'closed') {
      if (!closed) {
        closed = true;
        request.onClose?.();
      } else if (releaseTimer !== null) {
        // 停止后服务端先回传关闭：无需再等兜底定时器
        clearTimeout(releaseTimer);
        releaseTimer = null;
        request.onClose?.();
      }
      // 服务端主动关闭或停止后关闭：及时退订，避免原生监听器累积
      unsubscribe();
      return;
    }
    if (event.type === 'error') {
      request.onEvent({ type: 'error', text: event.text || '实时语音识别错误' });
      return;
    }
    if (event.type === 'ready') {
      request.onEvent({ type: 'ready', text: '' });
      return;
    }
    if (event.type === 'partial') {
      request.onEvent({ type: 'partial', text: event.text || '' });
      return;
    }
    if (event.type === 'final' && event.text) {
      request.onEvent({ type: 'final', text: event.text });
    }
  });

  request.onEvent({ type: 'loading', text: '正在连接腾讯云语音识别…' });
  try {
    // 前端 20s 超时覆盖原生连接超时（15s），避免网络黑洞时状态永久卡住
    await withTimeout(
      window.api.sttTencentStart(sessionId, {
        appId: credentials.appId.trim(),
        secretId: credentials.secretId.trim(),
        secretKey: credentials.secretKey.trim(),
        language: request.language || 'zh-CN',
      }),
      20_000,
      '连接腾讯云语音识别超时，请检查网络后重试',
    );
  } catch (error) {
    unsubscribe();
    throw new Error(error instanceof Error ? error.message : String(error), { cause: error });
  }

  request.onOpen?.();
  request.onEvent({ type: 'ready', text: '' });

  return {
    pushAudioFrame: (pcm16: Int16Array): void => {
      if (closed || pcm16.length === 0) return;
      void window.api.sttTencentPush(sessionId, toBase64(pcm16)).catch(() => undefined);
    },
    stop: (): void => {
      if (closed) return;
      closed = true;
      void window.api.sttTencentStop(sessionId).catch(() => undefined);
      // 等待服务端回传最后一帧的收尾结果后再退订并关闭会话
      releaseTimer = setTimeout(() => {
        releaseTimer = null;
        unsubscribe();
        request.onClose?.();
      }, FINAL_RESULT_WAIT_MS);
    },
  };
}
