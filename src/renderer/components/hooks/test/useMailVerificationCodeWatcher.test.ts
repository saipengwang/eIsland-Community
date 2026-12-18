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
 * @file useMailVerificationCodeWatcher.test.ts
 * @description 邮箱验证码上岛 Hook 测试：开关、基线建立、新邮件提取与去重。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lifecycleHooks } from '../../components/test/contentLifecycleHarness';
import { hookMocks } from '../../test/elementHarness';
import { browser, renderWithHooks, resetBrowser, runEffects, unmountHooks } from '../../../test/authHookHarness';
import useMailVerificationCodeWatcher from '../useMailVerificationCodeWatcher';
import type { MailAccountConfig, MailInboxItem } from '../../states/maxExpand/components/mail/types/mailTypes';
import type { NotificationData } from '../../../store/types';

vi.hoisted(() => { vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { hostname: 'localhost' } })); });
vi.mock('react', async (load) => ({ ...(await load<typeof import('react')>()), ...hookMocks, ...lifecycleHooks }));
const account: MailAccountConfig = {
  id: 'acc-1',
  label: 'work',
  emailAddress: 'work@example.com',
  imapHost: 'imap.example.com',
  imapPort: '993',
  imapSecure: true,
  authUser: 'work@example.com',
  authSecret: 'secret',
};
const readMailAccountState = vi.fn(async () => ({ configured: true, accounts: [account], activeAccount: account }));
const fetchInbox = vi.fn<(account: MailAccountConfig, limit: number, timeout: string) => Promise<MailInboxItem[] | null>>();
const isAccountConfigured = (value: MailAccountConfig): boolean => Boolean(value.imapHost?.trim() && value.authUser?.trim() && value.authSecret);
vi.mock('../../states/maxExpand/components/mail/utils/mailUtils', () => ({
  readMailAccountState: () => readMailAccountState(),
  fetchInbox: (account: MailAccountConfig, limit: number, timeout: string) => fetchInbox(account, limit, timeout),
  isAccountConfigured: (value: MailAccountConfig) => isAccountConfigured(value),
}));
const storeRead = vi.fn<(key: string) => Promise<unknown>>((key) => Promise.resolve(key === 'mail-verification-code-enabled'));
const mailMessageGet = vi.fn<(config: Record<string, unknown>, uid: string, validity?: string) => Promise<{ ok: boolean; items: { body: string }[]; message: string }>>(async () => ({ ok: true, items: [], message: '' }));
const notification = vi.fn<(data: NotificationData) => void>();
const t = (key: string): string => key;
const input = { t, setNotificationRef: { current: notification } };
/** IDLE 推送回调（api mock 注册时捕获，测试内直接触发推送）。 */
let pushCandidate: ((candidate: Record<string, string>) => void) | null = null;
const onMailCodeCandidate = vi.fn((callback: (candidate: Record<string, string>) => void) => {
  pushCandidate = callback;
  return () => { pushCandidate = null; };
});
const mailCodeIdleEnable = vi.fn<(account: Record<string, unknown>) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
const mailCodeIdleDisable = vi.fn<() => Promise<{ ok: boolean }>>(async () => ({ ok: true }));

/**
 * 构造一封收件箱摘要。
 * @param uid - 邮件 UID。
 * @param subject - 邮件主题。
 * @returns 邮件摘要对象。
 */
function mail(uid: string, subject: string): MailInboxItem {
  return { uid, subject, uidValidity: '7', from: 'from@example.com', to: 'work@example.com', date: '', size: 1, preview: '', body: '' };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetBrowser();
  notification.mockClear();
  pushCandidate = null;
  storeRead.mockImplementation((key) => Promise.resolve(key === 'mail-verification-code-enabled'));
  fetchInbox.mockReset();
  fetchInbox.mockResolvedValue([mail('3', '旧邮件'), mail('2', '更旧'), mail('1', '最旧')]);
  mailMessageGet.mockReset();
  mailMessageGet.mockResolvedValue({ ok: true, items: [], message: '' });
  onMailCodeCandidate.mockClear();
  mailCodeIdleEnable.mockClear();
  mailCodeIdleDisable.mockClear();
  vi.stubGlobal('window', Object.assign(browser, {
    api: { storeRead, mailMessageGet, mailInboxList: vi.fn(), onMailCodeCandidate, mailCodeIdleEnable, mailCodeIdleDisable },
  }));
});
afterEach(() => { unmountHooks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

/**
 * 挂载 Hook 并让首次轮询完成（二次渲染提交开关状态）。
 * @returns 异步初始化完成结果。
 */
async function mount(): Promise<void> {
  renderWithHooks(() => useMailVerificationCodeWatcher(input));
  runEffects();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
  renderWithHooks(() => useMailVerificationCodeWatcher(input));
  runEffects();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

/**
 * 推进一个轮询周期并等待轮询完成。
 * @returns 异步轮询完成结果。
 */
async function tick(): Promise<void> {
  await vi.advanceTimersByTimeAsync(60 * 1000);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

describe('useMailVerificationCodeWatcher 邮箱验证码上岛', () => {
  it('开关关闭时不轮询收件箱', async () => {
    storeRead.mockImplementation(() => Promise.resolve(false));
    await mount();
    expect(fetchInbox).not.toHaveBeenCalled();
    expect(notification).not.toHaveBeenCalled();
  });

  it('首次轮询只建立基线，历史邮件不上岛', async () => {
    await mount();
    expect(fetchInbox).toHaveBeenCalledOnce();
    expect(notification).not.toHaveBeenCalled();
  });

  it('新邮件主题含验证码时上岛并携带验证码', async () => {
    await mount();
    fetchInbox.mockResolvedValue([mail('4', '您的验证码是 654321'), mail('3', '旧邮件'), mail('2', '更旧')]);
    await tick();
    expect(notification).toHaveBeenCalledOnce();
    expect(notification).toHaveBeenCalledWith({
      title: 'notification.verificationCode.title',
      body: '您的验证码是 654321',
      icon: expect.any(String),
      type: 'verification-code',
      verificationCode: '654321',
    });
  });

  it('新邮件正文含验证码时拉取正文提取', async () => {
    await mount();
    fetchInbox.mockResolvedValue([mail('4', '登录提醒'), mail('3', '旧邮件'), mail('2', '更旧')]);
    mailMessageGet.mockResolvedValue({ ok: true, items: [{ body: '<p>验证码：778899</p>' }], message: '' });
    await tick();
    expect(mailMessageGet).toHaveBeenCalledOnce();
    expect(notification).toHaveBeenCalledWith(expect.objectContaining({ type: 'verification-code', verificationCode: '778899' }));
  });

  it('同一封邮件不重复上岛，无验证码的新邮件不上岛', async () => {
    await mount();
    fetchInbox.mockResolvedValue([mail('4', '普通通知邮件'), mail('3', '旧邮件'), mail('2', '更旧')]);
    await tick();
    expect(notification).not.toHaveBeenCalled();
    await tick();
    expect(notification).not.toHaveBeenCalled();
    expect(fetchInbox).toHaveBeenCalledTimes(3);
  });

  it('多封新邮件只上岛最新一封命中的验证码', async () => {
    await mount();
    fetchInbox.mockResolvedValue([mail('5', '您的验证码 111222'), mail('4', '您的验证码 333444'), mail('3', '旧邮件')]);
    await tick();
    expect(notification).toHaveBeenCalledOnce();
    expect(notification).toHaveBeenCalledWith(expect.objectContaining({ verificationCode: '111222' }));
  });

  it('IDLE 推送的新邮件即时上岛并启用 IDLE 任务', async () => {
    await mount();
    expect(mailCodeIdleEnable).toHaveBeenCalledWith(expect.objectContaining({ emailAddress: 'work@example.com' }));
    pushCandidate?.({ emailAddress: 'work@example.com', uid: '9', uidValidity: '7', subject: '您的验证码 998877', from: '', body: '' });
    await vi.advanceTimersByTimeAsync(0);
    expect(notification).toHaveBeenCalledOnce();
    expect(notification).toHaveBeenCalledWith(expect.objectContaining({ type: 'verification-code', verificationCode: '998877' }));
  });

  it('IDLE 重复推送同一封邮件不重复上岛，卸载时停止任务', async () => {
    await mount();
    pushCandidate?.({ emailAddress: 'work@example.com', uid: '9', uidValidity: '7', subject: '您的验证码 998877', from: '', body: '' });
    pushCandidate?.({ emailAddress: 'work@example.com', uid: '9', uidValidity: '7', subject: '您的验证码 998877', from: '', body: '' });
    await vi.advanceTimersByTimeAsync(0);
    expect(notification).toHaveBeenCalledOnce();
    unmountHooks();
    expect(mailCodeIdleDisable).toHaveBeenCalled();
  });
});
