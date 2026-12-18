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
 * @file localRealtimeStt.ts
 * @description 本地离线实时语音识别客户端：经本地模型服务加载
 *              vosk 中文模型，识别全部在 WebView 内的 WASM 中完成，
 *              不依赖任何服务器。
 * @author 鸡哥
 */

import withTimeout from './sttAsync';
import type { Model } from 'vosk-browser';
import type { RealtimeSttSession } from './types/realtimeSttSession';
import type { StartRealtimeSttRequest } from './types/startRealtimeSttRequest';

/** vosk 识别事件消息的最小结构（主入口未导出官方类型，此处按 dist 定义收窄） */
interface VoskRecognizerMessage {
  event: 'result' | 'partialresult';
  result: { text?: string; partial?: string };
}

/** 本地识别音频采样率（与语音输入采集管线一致） */
const SAMPLE_RATE = 16000;
/** 模型状态 IPC 超时：超时说明原生桥接异常，快速失败给出明确错误 */
const STATUS_TIMEOUT_MS = 10_000;
/** 模型加载超时：含 WASM 初始化、40MB 下载解压与 IndexedDB 持久化，首次加载给足余量 */
const LOAD_TIMEOUT_MS = 90_000;
/** 停止后等待收尾识别结果的时长：结果经 worker 异步回传，需保留监听器 */
const FINAL_RESULT_WAIT_MS = 300;

let modelPromise: Promise<Model> | null = null;

/**
 * 执行一次模型加载。
 * @param onLoading - 各加载阶段的进度回调。
 * @returns 已就绪的 vosk 模型。
 * @throws 模型未下载或加载失败、加载超时。
 */
async function loadModelOnce(onLoading: (text: string) => void): Promise<Model> {
  let pendingModel: Model | null = null;
  try {
    const { url } = await withTimeout(
      window.api.sttModelArchiveUrl(),
      STATUS_TIMEOUT_MS,
      '读取模型地址超时，请重启应用后重试',
    );
    onLoading('正在下载并解压本地识别模型…');
    const { Model: VoskModel } = await import('vosk-browser');
    // logLevel -2：只输出错误，避免 WASM 日志刷屏
    const model = await withTimeout(
      new Promise<Model>((resolve, reject) => {
        const instance = new VoskModel(url, -2);
        pendingModel = instance;
        instance.on('load', (message) => {
          if (message.event === 'load' && message.result) {
            resolve(instance);
            return;
          }
          reject(new Error('本地识别模型加载失败，请重新打开语音输入重试'));
        });
        instance.on('error', (message) => {
          const detail = 'error' in message ? message.error : '未知错误';
          reject(new Error(`本地识别模型加载失败（${String(detail)}）`));
        });
      }),
      LOAD_TIMEOUT_MS,
      '本地识别模型加载超时，请重新打开语音输入重试',
    );
    pendingModel = null;
    onLoading('正在初始化识别引擎…');
    return model;
  } catch (error) {
    // 加载失败或超时：终止可能仍在初始化的 WASM 实例，避免残留 worker 常驻内存
    if (pendingModel) {
      try {
        (pendingModel as Model).terminate();
      } catch {
        // 实例尚未完成初始化时 terminate 可能抛错，忽略
      }
    }
    // 加载失败时清空单例缓存，使下次调用可以重试
    modelPromise = null;
    throw error;
  }
}

/**
 * 加载 vosk 中文模型（进程内单例复用，避免重复解压模型包）。
 * 由 WASM worker 直接从本地模型服务下载归档并解压初始化：真实 HTTP
 * 传输不依赖 WebView2 自定义协议（大响应体无法送达渲染层），且端点
 * URL 跨重启稳定，vosk 的 IndexedDB 模型缓存（extracted.ok）可以命中。
 * @param onLoading - 各加载阶段的进度回调（仅首次加载触发）。
 * @returns 已就绪的 vosk 模型。
 * @throws 模型未下载或加载失败、加载超时。
 */
async function loadVoskModel(onLoading: (text: string) => void): Promise<Model> {
  if (!modelPromise) {
    modelPromise = loadModelOnce(onLoading);
  }
  return modelPromise;
}

/**
 * 启动本地离线实时语音识别会话。
 * @param request - 启动请求（无需登录 token）
 * @returns 可推送 PCM 音频帧并停止的识别会话
 * @throws 模型未下载、加载失败或引擎创建失败。
 */
export async function startLocalRealtimeStt(request: StartRealtimeSttRequest): Promise<RealtimeSttSession> {
  request.onEvent({ type: 'loading', text: '正在读取本地模型状态…' });
  const status = await withTimeout(
    window.api.sttModelStatus(),
    STATUS_TIMEOUT_MS,
    '读取本地模型状态超时，请重启应用后重试',
  );
  if (status.phase !== 'ready') {
    throw new Error('本地语音模型尚未下载，请在 AI 设置中下载后使用');
  }

  request.onEvent({ type: 'loading', text: '正在加载本地识别模型…' });
  const model = await loadVoskModel((text) => {
    request.onEvent({ text, type: 'loading' });
  });
  const recognizer = new model.KaldiRecognizer(SAMPLE_RATE);
  recognizer.on('partialresult', (message: unknown) => {
    const payload = message as VoskRecognizerMessage;
    if (payload.event !== 'partialresult') return;
    request.onEvent({ type: 'partial', text: payload.result?.partial || '' });
  });
  recognizer.on('result', (message: unknown) => {
    const payload = message as VoskRecognizerMessage;
    if (payload.event !== 'result') return;
    const text = payload.result?.text || '';
    if (text) {
      request.onEvent({ text, type: 'final' });
    }
  });

  request.onEvent({ type: 'ready', text: '' });
  let closed = false;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * 释放识别器并通知会话关闭。
   */
  const releaseRecognizer = (): void => {
    if (releaseTimer !== null) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
    try {
      recognizer.remove();
    } catch {
      // 引擎已释放时忽略
    }
    // 模型保持进程内单例复用，不调用 model.terminate()
    request.onClose?.();
  };

  return {
    pushAudioFrame: (pcm16: Int16Array): void => {
      if (closed || pcm16.length === 0) return;
      const samples = new Float32Array(pcm16.length);
      for (let index = 0; index < pcm16.length; index += 1) {
        samples[index] = pcm16[index] / 32768;
      }
      try {
        recognizer.acceptWaveformFloat(samples, SAMPLE_RATE);
      } catch {
        // 采集会话切换等场景下引擎可能已释放，忽略单帧失败
      }
    },
    stop: (): void => {
      if (closed) return;
      closed = true;
      try {
        // 结束录音时冲出引擎内部缓存，把剩余文本作为最终结果推送
        recognizer.retrieveFinalResult();
      } catch {
        releaseRecognizer();
        return;
      }
      // 收尾结果经 worker 异步回传，延迟注销识别器以保留 result 监听
      releaseTimer = setTimeout(releaseRecognizer, FINAL_RESULT_WAIT_MS);
    },
  };
}

/**
 * 读取本地语音模型状态（测试与设置页预检用，透传原生状态）。
 * @returns 模型状态快照（phase / progress / message）。
 */
export function getLocalSttModelStatus(): Promise<{
  phase: 'missing' | 'downloading' | 'ready' | 'error';
  progress: number;
  message: string;
}> {
  return window.api.sttModelStatus();
}

/**
 * 触发本地模型下载（设置页调用），进度经 onSttModelEvent 推送。
 * @returns 是否真正启动下载及未启动原因。
 */
export function downloadLocalSttModel(): Promise<{ started: boolean; reason?: string }> {
  return window.api.sttModelDownload();
}
