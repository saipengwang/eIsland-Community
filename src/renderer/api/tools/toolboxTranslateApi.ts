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
 * @file toolboxTranslateApi.ts
 * @description 工具箱翻译接口 — 直连 MyMemory 免费翻译 API（无需登录与服务端转发）
 * @author 鸡哥
 */

import type { TranslateResponse } from './types/translateResponse';
import type { TranslateApiResult } from './types/translateApiResult';

export type { TranslateResponse, TranslateApiResult };

const MYMEMORY_API_BASE = 'https://api.mymemory.translated.net/get';

/** 内部语言码 → MyMemory 语言码映射 */
const LANG_MAP: Record<string, string> = {
  zh: 'zh-CN',
  en: 'en',
  ja: 'ja',
  ko: 'ko',
  fr: 'fr',
  de: 'de',
  es: 'es',
  ru: 'ru',
};

/**
 * 按字符范围粗略推断源语言（MyMemory 不支持自动检测）。
 * @param text - 待翻译文本
 * @returns 推断的语言码
 */
function detectSourceLang(text: string): string {
  if (/[぀-ヿ]/.test(text)) return 'ja';
  if (/[가-힯]/.test(text)) return 'ko';
  if (/[Ѐ-ӿ]/.test(text)) return 'ru';
  if (/[一-鿿]/.test(text)) return 'zh';
  return 'en';
}

/**
 * 反转义 MyMemory 响应中的 HTML 实体。
 * @param text - 含实体的译文
 * @returns 反转义后的译文
 */
function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * 请求 MyMemory 翻译接口。
 * @param text - 待翻译文本
 * @param source - 源语言（'auto' 时本地推断）
 * @param target - 目标语言
 * @returns 翻译结果
 */
export async function fetchTranslate(
  text: string,
  source: string,
  target: string,
): Promise<TranslateApiResult> {
  const detected = source === 'auto' ? detectSourceLang(text) : source;
  const sourceLang = LANG_MAP[detected] ?? detected;
  const targetLang = LANG_MAP[target] ?? target;
  try {
    const url = `${MYMEMORY_API_BASE}?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(`${sourceLang}|${targetLang}`)}`;
    const response = await window.api.netFetch(url, {
      method: 'GET',
      timeoutMs: 15000,
    });
    if (!response?.ok) {
      return { success: false, message: `HTTP ${response?.status ?? 'unknown'}` };
    }

    const payload = JSON.parse(response.body) as {
      responseData?: { translatedText?: string; refSource?: string };
      responseStatus?: number | string;
      responseDetails?: string;
    };

    const translated = payload?.responseData?.translatedText;
    if (translated && String(payload?.responseStatus ?? '') === '200') {
      return {
        success: true,
        data: {
          targetText: decodeEntities(translated),
          source: sourceLang,
          target: targetLang,
          requestId: String(payload?.responseData?.refSource ?? ''),
        },
      };
    }
    return { success: false, message: payload?.responseDetails ?? '翻译失败' };
  } catch {
    return { success: false, message: '网络请求失败' };
  }
}
