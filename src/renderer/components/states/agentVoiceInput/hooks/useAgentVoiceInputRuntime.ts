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
 * @file useAgentVoiceInputRuntime.ts
 * @description Agent 语音输入运行时控制 Hook。
 * @author 鸡哥
 */

import { useEffect } from 'react';
import { startRealtimeStt } from '../../../../api/ai/realtimeStt';
import useIslandStore from '../../../../store/isLandStore';
import {
  AGENT_VOICE_AUDIO_CONSTRAINTS,
  AGENT_VOICE_FRAME_SIZE,
  AGENT_VOICE_MAX_RECORDING_MS,
  AGENT_VOICE_SILENCE_BLOCK_THRESHOLD,
  AGENT_VOICE_STT_LANGUAGE,
} from '../config/agentVoiceInputConfig';
import getAudioContextCtor from '../utils/agentVoiceInputAudio';
import { listMicCandidates, probeMicSignal, readTrackDeviceId } from '../utils/agentVoiceInputMicProbe';
import pushFloat32Frames from '../utils/agentVoiceInputPcm';
import { readEffectiveAudioVolume } from '../../../../utils/audio/volume';
import type { SttEngine } from '../../../../api/ai/types/realtimeSttEngine';

interface UseAgentVoiceInputRuntimeOptions {
  setStatusText: React.Dispatch<React.SetStateAction<string>>;
  setTranscript: React.Dispatch<React.SetStateAction<string>>;
  transcriptRef: React.MutableRefObject<string>;
}

let moduleSttCleanup: (() => void) | null = null;

/**
 * 管理语音输入采集、ASR 会话与清理流程。
 * @param options - 语音输入运行时控制配置。
 */
export default function useAgentVoiceInputRuntime(options: UseAgentVoiceInputRuntimeOptions): void {
  const { setStatusText, setTranscript, transcriptRef } = options;

  useEffect(() => {
    let active = true;
    let mediaStream: MediaStream | null = null;
    let audioContext: AudioContext | null = null;
    let sourceNode: MediaStreamAudioSourceNode | null = null;
    let processorNode: ScriptProcessorNode | null = null;
    let pending = new Float32Array(0) as Float32Array<ArrayBufferLike>;
    let sttSession: { pushAudioFrame: (pcm16: Int16Array) => void; stop: () => void } | null = null;
    let hasError = false;
    let autoCutoffTimer: ReturnType<typeof setTimeout> | null = null;
    // 采集期间连续全零的块数，用于识别输出数字静音的失效设备
    let silentBlocks = 0;
    // 已尝试过的设备 ID，避免在失效设备之间反复切换
    const triedDeviceIds = new Set<string>();
    // 静音自愈是否已经执行过，防止识别过程中反复重连
    let recoveredFromSilence = false;
    // 静音监测定时器
    let silenceWatchdog: ReturnType<typeof setInterval> | null = null;
    // 已确认（稳态）的识别文本：引擎按句推送，需累积保留前文，避免被后续 partial 覆盖
    let committedTranscript = '';
    // 是否已进入卸载收尾：收尾识别结果到达后仍要回写结果态
    let finishingOnUnmount = false;
    // 最近一次写入结果态的文本，避免收尾阶段重复触发
    let pushedFinalText = '';

    /**
     * 把引擎返回的片段并入已确认文本。
     * @param segment - 引擎返回的片段文本（partial 或 final）。
     * @returns 合并后的完整文本。
     */
    const composeTranscript = (segment: string): string => {
      const trimmed = segment.trim();
      if (!trimmed) return committedTranscript;
      return committedTranscript ? `${committedTranscript} ${trimmed}` : trimmed;
    };

    /**
     * 将当前累积文本写入结果态（仅内容变化时）。
     */
    const flushFinalToStore = (): void => {
      const text = transcriptRef.current?.trim() || '';
      if (!text || text === pushedFinalText) return;
      pushedFinalText = text;
      useIslandStore.getState().setStt(text);
    };

    const stopAll = (): void => {
      active = false;
      if (silenceWatchdog) {
        clearInterval(silenceWatchdog);
        silenceWatchdog = null;
      }
      processorNode?.disconnect();
      sourceNode?.disconnect();
      if (audioContext) {
        void audioContext.close().catch(() => {});
        audioContext = null;
      }
      if (mediaStream) {
        mediaStream.getTracks().forEach((track) => track.stop());
        mediaStream = null;
      }
      sttSession?.stop();
      sttSession = null;
      if (moduleSttCleanup === stopAll) moduleSttCleanup = null;
    };

    /**
     * 采集回调：统计设备是否输出数字静音，并把 PCM 帧推送给识别引擎。
     * @param event - 浏览器音频采集事件。
     */
    const handleAudioProcess = (event: AudioProcessingEvent): void => {
      if (!active || !sttSession) return;
      const input = event.inputBuffer.getChannelData(0);
      if (input && input.length > 0) {
        const audible = input.some((value) => value !== 0);
        // 连续全零说明当前设备输出数字静音，需改用其它麦克风
        silentBlocks = audible ? 0 : silentBlocks + 1;
      }
      if (!input || input.length === 0) return;
      const samples = new Float32Array(input.length) as Float32Array<ArrayBufferLike>;
      samples.set(input);
      pending = pushFloat32Frames({
        pending,
        input: samples,
        frameSize: AGENT_VOICE_FRAME_SIZE,
        onFrame: (pcm16) => {
          sttSession?.pushAudioFrame(pcm16);
        },
      });
    };

    /**
     * 当前设备输出数字静音时，切换到其它能采集到信号的麦克风。
     */
    const switchToWorkingMicrophone = async (): Promise<void> => {
      if (!active) return;
      setStatusText('当前麦克风无信号，正在切换设备…');
      const candidates = await listMicCandidates();
      if (!active) return;
      const untried = candidates.filter((candidate) => !triedDeviceIds.has(candidate.deviceId));
      for (let index = 0; index < untried.length; index += 1) {
        const candidate = untried[index];
        triedDeviceIds.add(candidate.deviceId);
        // 设备探测必须串行，避免多个麦克风同时占用导致无法打开。
        // eslint-disable-next-line no-await-in-loop -- 逐个探测麦克风，需串行占用设备。
        const signal = await probeMicSignal(candidate.deviceId);
        if (!active) return;
        if (!signal?.hasSignal) continue;
        try {
          // eslint-disable-next-line no-await-in-loop -- 与探测保持串行，确保同一时刻只占用一个设备。
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: { ...AGENT_VOICE_AUDIO_CONSTRAINTS, deviceId: { exact: candidate.deviceId } },
            video: false,
          });
          if (!active) {
            stream.getTracks().forEach((track) => track.stop());
            return;
          }
          mediaStream?.getTracks().forEach((track) => track.stop());
          mediaStream = stream;
          sourceNode?.disconnect();
          processorNode?.disconnect();
          if (!audioContext) {
            setStatusText('麦克风不可用');
            return;
          }
          sourceNode = audioContext.createMediaStreamSource(stream);
          processorNode = audioContext.createScriptProcessor(1024, 1, 1);
          processorNode.onaudioprocess = handleAudioProcess;
          sourceNode.connect(processorNode);
          processorNode.connect(audioContext.destination);
          silentBlocks = 0;
          setStatusText('正在聆听…');
          return;
        } catch {
          // 该设备无法打开，继续尝试下一个
        }
      }
      setStatusText('未检测到可用的麦克风');
    };

    if (moduleSttCleanup) {
      moduleSttCleanup();
      moduleSttCleanup = null;
    }
    moduleSttCleanup = stopAll;

    const start = async (): Promise<void> => {
      const targetVolume = await readEffectiveAudioVolume('effect').catch(() => 1);
      const triggerSound = new Audio('../audio/AGENT.wav');
      triggerSound.volume = targetVolume;
      void triggerSound.play().catch(() => {
        triggerSound.src = './public/audio/AGENT.wav';
        triggerSound.volume = targetVolume;
        void triggerSound.play().catch(() => {});
      });

      const { aiConfig } = useIslandStore.getState();
      const engine: SttEngine = aiConfig.sttEngine === 'tencent-direct' ? 'tencent-direct' : 'local';

      try {
        sttSession = await startRealtimeStt({
          engine,
          tencent: engine === 'tencent-direct'
            ? {
              appId: aiConfig.sttTencentAppId,
              secretId: aiConfig.sttTencentSecretId,
              secretKey: aiConfig.sttTencentSecretKey,
            }
            : undefined,
          language: AGENT_VOICE_STT_LANGUAGE,
          onOpen: () => {
            // 引擎连接已建立；识别尚未就绪
          },
          onClose: () => {
            // 卸载收尾：引擎停止后会回传最后一句，到达时再写入结果态
            if (finishingOnUnmount) {
              flushFinalToStore();
              return;
            }
            if (!active) return;
            if (!hasError) {
              setStatusText('识别已结束');
            }
          },
          onEvent: (event) => {
            // final 需在卸载后仍生效：收尾结果晚于清理函数到达，先更新引用供回写使用
            if (event.type === 'final' && event.text) {
              committedTranscript = composeTranscript(event.text);
              transcriptRef.current = committedTranscript;
              if (active) setTranscript(committedTranscript);
              return;
            }
            if (!active) return;
            if (event.type === 'loading') {
              // 引擎准备阶段（读取模型状态 / 加载模型 / 建立连接）的进度提示
              setStatusText(event.text || '正在准备识别引擎…');
              return;
            }
            if (event.type === 'ready') {
              setStatusText('正在聆听…');
              return;
            }
            if (event.type === 'error') {
              hasError = true;
              setStatusText(event.text || '实时识别失败');
              return;
            }
            if (event.type === 'partial') {
              // partial 是当前句的非稳态结果，拼在已确认文本之后；空 partial 不清空前文
              const text = composeTranscript(event.text || '');
              setTranscript(text);
              transcriptRef.current = text;
            }
          },
        });
      } catch (error) {
        hasError = true;
        setStatusText(
          error instanceof Error && error.message
            ? error.message
            : '无法连接语音识别服务',
        );
        return;
      }

      if (!active) {
        sttSession?.stop();
        sttSession = null;
        return;
      }

      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: AGENT_VOICE_AUDIO_CONSTRAINTS,
          video: false,
        });
        triedDeviceIds.add(readTrackDeviceId(mediaStream));

        if (!active) {
          mediaStream.getTracks().forEach((track) => track.stop());
          mediaStream = null;
          return;
        }

        const AudioContextCtor = getAudioContextCtor();
        if (!AudioContextCtor) {
          // 采集无法开始，立即释放已建立的识别会话，避免原生连接空转
          hasError = true;
          setStatusText('当前环境不支持音频采集');
          stopAll();
          return;
        }

        audioContext = new AudioContextCtor({ sampleRate: 16000 });
        sourceNode = audioContext.createMediaStreamSource(mediaStream);
        processorNode = audioContext.createScriptProcessor(1024, 1, 1);
        processorNode.onaudioprocess = handleAudioProcess;

        sourceNode.connect(processorNode);
        processorNode.connect(audioContext.destination);

        autoCutoffTimer = setTimeout(() => {
          if (!active) return;
          setStatusText('已达最大录音时长（1分钟）');
          stopAll();
        }, AGENT_VOICE_MAX_RECORDING_MS);

        silenceWatchdog = setInterval(() => {
          if (!active || recoveredFromSilence) return;
          if (silentBlocks < AGENT_VOICE_SILENCE_BLOCK_THRESHOLD) return;
          silentBlocks = 0;
          recoveredFromSilence = true;
          // eslint-disable-next-line @typescript-eslint/no-floating-promises -- 定时器回调必须同步返回；切换设备的异常已在函数内部消化。
          void switchToWorkingMicrophone();
        }, AGENT_VOICE_SILENCE_BLOCK_THRESHOLD * 64);
      } catch {
        // 采集失败时同样释放识别会话，避免麦克风不可用却保持连接
        hasError = true;
        setStatusText('麦克风权限被拒绝或不可用');
        stopAll();
      }
    };

    void start();

    return () => {
      // 进入卸载收尾：引擎停止后可能还会回传最后一句，需在到达后再写入结果态
      finishingOnUnmount = true;
      if (autoCutoffTimer) clearTimeout(autoCutoffTimer);
      const finalText = transcriptRef.current?.trim();
      stopAll();
      if (finalText) {
        requestAnimationFrame(() => {
          flushFinalToStore();
        });
      }
    };
  }, [setStatusText, setTranscript, transcriptRef]);
}
