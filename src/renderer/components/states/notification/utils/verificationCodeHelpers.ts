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
 * @file verificationCodeHelpers.ts
 * @description 邮件验证码提取纯工具函数：HTML 剥离与验证码识别。
 * @author 鸡哥
 */

/** HTML 实体解码映射 */
const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

/**
 * 剥离 HTML 标签并解码常见实体，得到可检索的纯文本
 * @param html - 邮件正文（HTML 或纯文本）
 * @returns 纯文本内容
 */
export function htmlToPlainText(html: string): string {
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g, (entity) => HTML_ENTITIES[entity.toLowerCase()] ?? ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 10)));
  return text.replace(/\s+/g, ' ');
}

/**
 * 判断候选验证码是否可用（排除年份等常见误报）
 * @param value - 候选验证码
 * @returns 是否可用
 */
function isUsableCode(value: string): boolean {
  if (value.length < 4 || value.length > 8) return false;
  // 19xx / 20xx 的 4 位数字更可能是年份而非验证码。
  if (/^(?:19|20)\d{2}$/.test(value)) return false;
  return true;
}

/** 关键词后的验证码捕获（纯数字优先） */
const KEYWORD_NUMBER_PATTERNS = [
  /(?:验证码|校验码|动态码|动态密码|安全码|激活码|登录码|提取码)[^0-9A-Za-z]{0,12}(?:是|为|:|：)?\s*(\d{4,8})/g,
  /\b(?:code|otp|passcode|pin)\b[^0-9A-Za-z]{0,12}(?:is|:)?\s*(\d{4,8})/gi,
];

/** 关键词后的验证码捕获（字母数字混合，至少含一位数字） */
const KEYWORD_ALNUM_PATTERNS = [
  /(?:验证码|校验码|动态码|动态密码|安全码|激活码|登录码|提取码)[^0-9A-Za-z]{0,12}(?:是|为|:|：)?\s*([A-Z0-9]{4,8})/g,
  /\b(?:code|otp|passcode|pin)\b[^0-9A-Za-z]{0,12}(?:is|:)?\s*([A-Z0-9]{4,8})/gi,
];

/** 无关键词兜底：独占一行的 4-8 位数字（纯文本邮件常见排版） */
const STANDALONE_LINE_PATTERN = /(?:^|\n)\s*(\d{4,8})\s*(?=\n|$)/g;

/** 无关键词兜底：孤立的 6 位数字 */
const ISOLATED_SIX_DIGIT_PATTERN = /\b(\d{6})\b/g;

/**
 * 在文本中查找首个可用的验证码
 * @param pattern - 含单个捕获组的正则
 * @param text - 待检索文本
 * @param mixed - 捕获组是否为字母数字混合（需要至少一位数字与一位字母）
 * @returns 验证码，未命中返回 null
 */
function matchFirst(pattern: RegExp, text: string, mixed = false): string | null {
  for (const match of text.matchAll(pattern)) {
    const value = match[1];
    if (!isUsableCode(value)) continue;
    if (mixed && !(/\d/.test(value) && /[A-Z]/.test(value))) continue;
    return value;
  }
  return null;
}

/**
 * 从邮件文本（主题或正文）中提取验证码
 * @param text - 待提取文本（建议先经 htmlToPlainText 处理正文）
 * @returns 验证码，未识别返回 null
 */
export function extractVerificationCode(text: string): string | null {
  if (!text.trim()) return null;
  for (const pattern of KEYWORD_NUMBER_PATTERNS) {
    const value = matchFirst(pattern, text);
    if (value) return value;
  }
  for (const pattern of KEYWORD_ALNUM_PATTERNS) {
    const value = matchFirst(pattern, text, true);
    if (value) return value;
  }
  return matchFirst(STANDALONE_LINE_PATTERN, text)
    ?? matchFirst(ISOLATED_SIX_DIGIT_PATTERN, text);
}

/**
 * 从邮件主题与正文（HTML）中提取验证码
 * @param subject - 邮件主题
 * @param bodyHtml - 邮件正文（HTML）
 * @returns 验证码，未识别返回 null
 */
export function extractVerificationCodeFromMail(subject: string, bodyHtml: string): string | null {
  return extractVerificationCode(subject) ?? extractVerificationCode(htmlToPlainText(bodyHtml));
}
