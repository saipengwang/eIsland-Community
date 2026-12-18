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
 * @file useTranslateTool.test.ts
 * @description 翻译 Hook 真实会话与网络接口、语言交换、加载守卫、错误反馈和剪贴板测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTranslateTool } from '../useTranslateTool';
import * as translateApi from '../../../../../../../api/tools/toolboxTranslateApi';
import { renderWithHooks, resetLifecycle } from '../../../setting/hooks/test/settingsCoverageHarness';

const translate = vi.hoisted(() => {
  vi.stubGlobal('window', { location: { hostname: 'app' } });
  return vi.fn<(key: string) => string>((key) => key);
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  ...(await import('../../../../../../test/elementHarness')).hookMocks,
  ...(await import('../../../setting/hooks/test/settingsCoverageHarness')).lifecycleHooks
}));

const netFetch = vi.fn<Window['api']['netFetch']>();
const getItem = vi.fn<Storage['getItem']>();
const writeText = vi.fn<(text: string) => Promise<void>>();

/**
 * 求值真实 Hook，保留公开输入状态。
 * @returns 当前翻译状态和操作。
 */
function view() {
  return renderWithHooks(useTranslateTool);
}

/**
 * 等待真实 fetchTranslate 的异步反馈。
 * @returns 回调队列处理完成。
 */
async function settle(): Promise<void> {
  await Array.from({ length: 12 }).reduce<Promise<void>>((previous) => previous.then(() => undefined), Promise.resolve());
}

beforeEach(() => {
  resetLifecycle();
  vi.clearAllMocks();
  getItem.mockReturnValue('token');
  netFetch.mockResolvedValue({ ok: true, status: 200, body: JSON.stringify({ responseData: { translatedText: 'Hello', refSource: 'id' }, responseStatus: 200 }) });
  writeText.mockResolvedValue(undefined);
  vi.stubGlobal('window', { api: { netFetch }, location: { hostname: 'app' } });
  vi.stubGlobal('localStorage', { getItem });
  vi.stubGlobal('navigator', { clipboard: { writeText } });
});
afterEach(() => vi.unstubAllGlobals());

describe('useTranslateTool real session and API', () => {
  it('ignores empty input and automatic-language swaps or copying an empty result', () => {
    const current = view();
    expect(current.sourceLang).toBe('auto');
    expect(current.targetLang).toBe('en');
    current.handleSwapLanguages();
    current.handleCopyResult();
    current.setSourceText(' ');
    view().handleTranslate();
    expect(netFetch).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(view().sourceLang).toBe('auto');
  });

  it.each(['absent', 'denied'])('免登录直连翻译接口，本地 token %s 不影响使用', async (reason) => {
    if (reason === 'absent') getItem.mockReturnValue(null);
    else getItem.mockImplementation(() => { throw new Error('denied'); });
    view().setSourceText('你好');
    view().handleTranslate();
    await settle();
    expect(view().resultText).toBe('Hello');
    expect(view().translating).toBe(false);
    expect(netFetch).toHaveBeenCalledTimes(1);
    expect(netFetch).toHaveBeenCalledWith('https://api.mymemory.translated.net/get?q=%E4%BD%A0%E5%A5%BD&langpair=zh-CN%7Cen', expect.objectContaining({
      method: 'GET',
    }));
  });

  it('uses real request parameters, suppresses repeated submits, swaps text/languages and clears', async () => {
    let resolve!: (value: Awaited<ReturnType<Window['api']['netFetch']>>) => void;
    netFetch.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    view().setSourceLang('zh');
    view().setTargetLang('en');
    view().setSourceText(' 你好 ');
    view().handleTranslate();
    expect(view().translating).toBe(true);
    view().handleTranslate();
    expect(netFetch).toHaveBeenCalledTimes(1);
    expect(netFetch).toHaveBeenCalledWith('https://api.mymemory.translated.net/get?q=%20%E4%BD%A0%E5%A5%BD%20&langpair=zh-CN%7Cen', expect.objectContaining({
      method: 'GET',
    }));
    resolve({ ok: true, status: 200, body: JSON.stringify({ responseData: { translatedText: 'Hello' }, responseStatus: 200 }) });
    await settle();
    expect(view().resultText).toBe('Hello');
    expect(view().translating).toBe(false);
    view().handleCopyResult();
    expect(writeText).toHaveBeenCalledWith('Hello');
    view().handleSwapLanguages();
    expect(view()).toMatchObject({ sourceLang: 'en', targetLang: 'zh', sourceText: 'Hello', resultText: ' 你好 ' });
    writeText.mockRejectedValueOnce(new Error('clipboard denied'));
    view().handleCopyResult();
    await settle();
    view().handleClearAll();
    expect(view()).toMatchObject({ sourceText: '', resultText: '' });
  });

  it.each([
    { responseStatus: 403, responseDetails: 'Service unavailable' },
    { responseStatus: 200 },
    { responseStatus: 403, responseDetails: '' }
  ])('shows real API failure message for %j', async (payload) => {
    netFetch.mockResolvedValueOnce({ ok: true, status: 200, body: JSON.stringify(payload) });
    view().setSourceText('hello');
    view().handleTranslate();
    await settle();
    expect(view().resultText).toBe(payload.responseDetails ?? '翻译失败');
    expect(view().translating).toBe(false);
  });

  it('finishes loading when native networking rejects', async () => {
    netFetch.mockRejectedValueOnce(new Error('offline'));
    view().setSourceText('hello');
    view().handleTranslate();
    await settle();
    expect(view().resultText).toBe('网络请求失败');
    expect(view().translating).toBe(false);
  });

  it('uses the translated fallback when the API failure has no optional message', async () => {
    const request = vi.spyOn(translateApi, 'fetchTranslate').mockResolvedValueOnce({ success: false });
    view().setSourceText('hello');
    view().handleTranslate();
    await settle();
    expect(view().resultText).toBe('maxExpand.toolbox.translate.error');
    expect(view().translating).toBe(false);
    request.mockRestore();
  });
});
