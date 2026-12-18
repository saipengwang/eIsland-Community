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
 * @file verificationCodeHelpers.test.ts
 * @description 邮件验证码提取纯工具函数测试
 * @author 鸡哥
 */

import { describe, expect, it } from 'vitest';
import { extractVerificationCode, extractVerificationCodeFromMail, htmlToPlainText } from '../verificationCodeHelpers';

describe('htmlToPlainText', () => {
  it('strips tags, script blocks and decodes entities', () => {
    expect(htmlToPlainText('<p>您的验证码是&nbsp;<b>123456</b></p>')).toBe(' 您的验证码是 123456 ');
    expect(htmlToPlainText('<script>var code = "0000";</script>正文')).toBe(' 正文');
    expect(htmlToPlainText('a &amp; b &lt;c&gt; &#x4F60; &#22909;')).toBe('a & b <c> 你 好');
  });
});

describe('extractVerificationCode', () => {
  it('extracts numeric code after Chinese keywords', () => {
    expect(extractVerificationCode('您的验证码是 123456，10 分钟内有效')).toBe('123456');
    expect(extractVerificationCode('【某某科技】校验码：8392，请勿泄露')).toBe('8392');
    expect(extractVerificationCode('动态密码 482913 用于登录')).toBe('482913');
  });

  it('extracts numeric code after English keywords case-insensitively', () => {
    expect(extractVerificationCode('Your verification code is 654321')).toBe('654321');
    expect(extractVerificationCode('OTP: 90210')).toBe('90210');
    expect(extractVerificationCode('login code 314159 expires soon')).toBe('314159');
  });

  it('extracts mixed alphanumeric code with at least one digit', () => {
    expect(extractVerificationCode('您的验证码为 A1B2C3，请勿泄露')).toBe('A1B2C3');
    expect(extractVerificationCode('Your code: 7X9K2')).toBe('7X9K2');
  });

  it('rejects words without digits after keywords', () => {
    expect(extractVerificationCode('Your code is ready')).toBeNull();
    expect(extractVerificationCode('验证码已失效')).toBeNull();
  });

  it('rejects year-like 4 digit values after keywords', () => {
    expect(extractVerificationCode('code: 2026 report')).toBeNull();
  });

  it('falls back to standalone line digits', () => {
    expect(extractVerificationCode('请在页面输入以下验证码\n284619\n完成验证')).toBe('284619');
  });

  it('falls back to isolated 6 digit numbers without keywords', () => {
    expect(extractVerificationCode('您正在登录，若非本人操作请忽略。数字 583920 请勿告知他人。')).toBe('583920');
  });

  it('returns null for empty or code-less text', () => {
    expect(extractVerificationCode('')).toBeNull();
    expect(extractVerificationCode('   ')).toBeNull();
    expect(extractVerificationCode('这是一封普通的通知邮件，没有任何数字凭证。')).toBeNull();
    expect(extractVerificationCode('订单号 98234716502 请查收')).toBeNull();
  });
});

describe('extractVerificationCodeFromMail', () => {
  it('prefers subject code and falls back to HTML body', () => {
    expect(extractVerificationCodeFromMail('您的验证码 445566', '<p>无关正文</p>')).toBe('445566');
    expect(extractVerificationCodeFromMail('登录提醒', '<div>验证码：<span>778899</span></div>')).toBe('778899');
  });

  it('skips script content inside body', () => {
    expect(extractVerificationCodeFromMail('通知', '<script>var code="111111";</script><p>code: 222222</p>')).toBe('222222');
  });
});
