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
 * @file agentVoiceInputMicProbe.ts
 * @description 麦克风可用性探测：部分设备（蓝牙耳机、多声道声卡等）会输出
 *              恒为零的数字静音，导致识别始终没有文字。本模块按 groupId
 *              归并设备后逐个探测，挑出真正能采集到信号的麦克风。
 * @author 鸡哥
 */

import getAudioContextCtor from './agentVoiceInputAudio';

/** 单块采集大小：16kHz 下约 64ms，足以判断设备是否持续出声 */
const PROBE_BLOCK_SIZE = 1024;
/** 单个设备的观测时长：需覆盖设备刚打开时的静音启动段 */
const PROBE_WINDOW_MS = 600;
/** 系统默认设备别名 */
const DEFAULT_DEVICE_ID = 'default';

/** 麦克风候选设备 */
export interface MicCandidate {
  /** 设备 ID，供 getUserMedia 的 deviceId 约束使用 */
  deviceId: string;
  /** 设备标签，仅用于提示与排查 */
  label: string;
  /** 设备分组 ID：同一分组代表同一物理设备 */
  groupId: string;
}

/** 设备信号观测结果 */
export interface MicSignal {
  /** 是否采集到非零样本 */
  hasSignal: boolean;
  /** 观测到的最大绝对幅度 */
  peak: number;
}

/**
 * 读取音频流实际使用的设备 ID。
 * @param stream - 音频流。
 * @returns 设备 ID；无法读取时返回空字符串。
 */
export function readTrackDeviceId(stream: MediaStream | null): string {
  if (!stream) return '';
  const tracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
  const [track] = tracks;
  if (!track || typeof track.getSettings !== 'function') return '';
  return track.getSettings().deviceId || '';
}

/**
 * 枚举可用麦克风候选：同一物理设备（相同 groupId）只保留一条，优先保留
 * 具体设备而非系统别名，避免对同一硬件重复探测。
 * @returns 候选设备列表；枚举失败时返回空数组。
 */
export async function listMicCandidates(): Promise<MicCandidate[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  let devices: MediaDeviceInfo[];
  try {
    devices = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return [];
  }
  const byGroup = new Map<string, MediaDeviceInfo>();
  const aliasByGroup = new Map<string, MediaDeviceInfo>();
  devices.forEach((device) => {
    if (device.kind !== 'audioinput') return;
    const groupId = device.groupId || device.deviceId;
    if (device.deviceId === DEFAULT_DEVICE_ID || device.deviceId === 'communications') {
      if (!aliasByGroup.has(groupId)) aliasByGroup.set(groupId, device);
      return;
    }
    if (!byGroup.has(groupId)) byGroup.set(groupId, device);
  });
  const candidates: MicCandidate[] = [];
  byGroup.forEach((device, groupId) => {
    candidates.push({ groupId, deviceId: device.deviceId, label: device.label });
  });
  aliasByGroup.forEach((device, groupId) => {
    if (!byGroup.has(groupId)) {
      candidates.push({ groupId, deviceId: device.deviceId, label: device.label });
    }
  });
  return candidates;
}

/**
 * 打开指定设备并观测其输出是否为数字静音。
 * @param deviceId - 目标设备 ID。
 * @returns 观测结果；设备无法打开时返回 null。
 */
export async function probeMicSignal(deviceId: string): Promise<MicSignal | null> {
  const AudioContextCtor = getAudioContextCtor();
  if (!AudioContextCtor || !navigator.mediaDevices?.getUserMedia) return null;

  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let processor: ScriptProcessorNode | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: deviceId }, channelCount: 1 },
      video: false,
    });
    context = new AudioContextCtor({ sampleRate: 16000 });
    source = context.createMediaStreamSource(stream);
    const node = context.createScriptProcessor(PROBE_BLOCK_SIZE, 1, 1);
    processor = node;
    let nonZero = 0;
    let peak = 0;

    // 观测窗口内一旦出现非零样本即判定设备有效，否则等待窗口结束按样本统计结果。
    const observed = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, PROBE_WINDOW_MS);
      node.onaudioprocess = (event: AudioProcessingEvent): void => {
        const samples = event.inputBuffer.getChannelData(0);
        for (let index = 0; index < samples.length; index += 1) {
          const value = samples[index];
          if (value !== 0) nonZero += 1;
          const magnitude = Math.abs(value);
          if (magnitude > peak) peak = magnitude;
        }
        if (nonZero > 0) {
          clearTimeout(timer);
          resolve();
        }
      };
    });
    source.connect(processor);
    processor.connect(context.destination);

    await observed;
    return { peak, hasSignal: nonZero > 0 };
  } catch {
    return null;
  } finally {
    processor?.disconnect();
    source?.disconnect();
    if (context) {
      try {
        await context.close();
      } catch {
        // 关闭失败不影响探测结论
      }
    }
    stream?.getTracks().forEach((track) => track.stop());
  }
}
