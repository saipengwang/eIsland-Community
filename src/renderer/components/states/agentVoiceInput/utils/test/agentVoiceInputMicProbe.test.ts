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
 * @file agentVoiceInputMicProbe.test.ts
 * @description 麦克风设备枚举、分组去重与数字静音识别测试。
 * @author 鸡哥
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = {
  getUserMedia: vi.fn<(constraints: MediaStreamConstraints) => Promise<MediaStream>>(),
  enumerateDevices: vi.fn<() => Promise<MediaDeviceInfo[]>>(),
  trackStop: vi.fn<() => void>(),
  close: vi.fn<() => Promise<void>>(),
  play: vi.fn<() => Promise<void>>(),
  contexts: [] as NativeContext[]
};

interface NativeAudio {
  volume: number;
  src: string;
  play: () => Promise<void>;
}
/** 创建可由 new 调用的浏览器 Audio 叶对象。
 * @param src - 原生资源地址
 * @returns 原生音频对象
 */
function createNativeAudio(src: string): NativeAudio {
  return {
    src,
    volume: 1,
    play: native.play
  };
}

class NativeContext {
  destination = {};

  sampleRate = 16000;

  processor = {
    disconnect: vi.fn<() => void>(),
    connect: vi.fn<(target: unknown) => void>(),
    onaudioprocess: null as ((event: AudioProcessingEvent) => void) | null
  };

  source = {
    connect: vi.fn<(target: unknown) => void>(),
    disconnect: vi.fn<() => void>()
  };

  close = native.close;

  /** 记录原生音频采集上下文。
   * @param options - 原生参数
   */
  constructor(public options: AudioContextOptions) {
    native.contexts.push(this);
  }

  createMediaStreamSource = vi.fn<(stream: MediaStream) => NativeContext['source']>(() => this.source);

  createScriptProcessor = vi.fn<(size: number, inputs: number, outputs: number) => NativeContext['processor']>(() => this.processor);
}

/** 构造媒体设备信息。
 * @param deviceId - 设备 ID
 * @param label - 设备标签
 * @param groupId - 分组 ID
 * @param kind - 设备类型
 * @returns 媒体设备信息
 */
function createDevice(deviceId: string, label: string, groupId: string, kind: MediaDeviceKind = 'audioinput'): MediaDeviceInfo {
  return {
    deviceId,
    groupId,
    kind,
    label,
    toJSON: () => ({ deviceId, groupId, kind, label })
  };
}

/**
 * 构造带样本的采集回调事件。
 * @param samples - 浮点样本
 * @returns 采集事件
 */
function createProcessEvent(samples: Float32Array): AudioProcessingEvent {
  return {
    inputBuffer: {
      getChannelData: () => samples
    }
  } as unknown as AudioProcessingEvent;
}

let module: typeof import('../agentVoiceInputMicProbe');

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  native.contexts = [];
  native.close.mockResolvedValue(undefined);
  native.trackStop.mockReset();
  native.getUserMedia.mockResolvedValue({
    getTracks: () => [{
      stop: native.trackStop
    }]
  } as unknown as MediaStream);
  native.enumerateDevices.mockResolvedValue([]);
  vi.stubGlobal('window', { AudioContext: NativeContext });
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: native.getUserMedia,
      enumerateDevices: native.enumerateDevices
    }
  });
  vi.stubGlobal('Audio', vi.fn(createNativeAudio));
  module = await import('../agentVoiceInputMicProbe');
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('listMicCandidates', () => {
  it('keeps one entry per physical device and prefers concrete ids over aliases', async () => {
    native.enumerateDevices.mockResolvedValue([
      createDevice('default', '默认麦克风', 'group-a'),
      createDevice('mic-a', '麦克风 A', 'group-a'),
      createDevice('communications', '通信麦克风', 'group-b'),
      createDevice('mic-b', '麦克风 B', 'group-b'),
      createDevice('speaker-a', '扬声器', 'group-c', 'audiooutput')
    ]);
    const candidates = await module.listMicCandidates();
    expect(candidates).toEqual([
      {
        deviceId: 'mic-a',
        label: '麦克风 A',
        groupId: 'group-a'
      },
      {
        deviceId: 'mic-b',
        label: '麦克风 B',
        groupId: 'group-b'
      }
    ]);
  });

  it('falls back to alias entries when no concrete device id exists for the group', async () => {
    native.enumerateDevices.mockResolvedValue([
      createDevice('default', '默认麦克风', 'group-a')
    ]);
    const candidates = await module.listMicCandidates();
    expect(candidates).toEqual([
      {
        deviceId: 'default',
        label: '默认麦克风',
        groupId: 'group-a'
      }
    ]);
  });

  it('returns an empty list when enumeration is unavailable or fails', async () => {
    vi.stubGlobal('navigator', {
      mediaDevices: {}
    });
    expect(await module.listMicCandidates()).toEqual([]);
    vi.stubGlobal('navigator', {
      mediaDevices: {
        enumerateDevices: native.enumerateDevices
      }
    });
    native.enumerateDevices.mockRejectedValue(new Error('denied'));
    expect(await module.listMicCandidates()).toEqual([]);
  });
});

describe('probeMicSignal', () => {
  it('reports a silent device when every sample is exactly zero', async () => {
    const promise = module.probeMicSignal('mic-dead');
    await vi.waitFor(() => expect(native.contexts).toHaveLength(1));
    native.contexts[0]?.processor.onaudioprocess?.(createProcessEvent(new Float32Array(1024)));
    const signal = await promise;
    expect(signal).toEqual({
      hasSignal: false,
      peak: 0
    });
    expect(native.trackStop).toHaveBeenCalledOnce();
    expect(native.close).toHaveBeenCalledOnce();
  });

  it('reports signal and peak amplitude for a working device', async () => {
    const promise = module.probeMicSignal('mic-good');
    await vi.waitFor(() => expect(native.contexts).toHaveLength(1));
    const samples = new Float32Array(1024);
    samples[10] = 0.25;
    samples[20] = -0.5;
    native.contexts[0]?.processor.onaudioprocess?.(createProcessEvent(samples));
    const signal = await promise;
    expect(signal).toEqual({
      hasSignal: true,
      peak: 0.5
    });
  });

  it('returns null when the device cannot be opened', async () => {
    native.getUserMedia.mockRejectedValue(new Error('denied'));
    expect(await module.probeMicSignal('mic-denied')).toBeNull();
  });

  it('returns null when no AudioContext implementation exists', async () => {
    vi.stubGlobal('window', {});
    expect(await module.probeMicSignal('mic-any')).toBeNull();
  });
});

describe('readTrackDeviceId', () => {
  it('reads the device id from the first audio track settings', () => {
    const getSettings = vi.fn(() => ({
      deviceId: 'physical-mic-1'
    }));
    expect(module.readTrackDeviceId({
      getAudioTracks: () => [{ getSettings }]
    } as unknown as MediaStream)).toBe('physical-mic-1');
    expect(getSettings).toHaveBeenCalledOnce();
  });

  it('returns an empty id for a missing stream or unsupported track', () => {
    expect(module.readTrackDeviceId(null)).toBe('');
    expect(module.readTrackDeviceId({
      getAudioTracks: () => []
    } as unknown as MediaStream)).toBe('');
    expect(module.readTrackDeviceId({
      getAudioTracks: () => [{}]
    } as unknown as MediaStream)).toBe('');
  });
});
