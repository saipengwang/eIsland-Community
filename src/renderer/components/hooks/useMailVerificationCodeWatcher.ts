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
 * @file useMailVerificationCodeWatcher.ts
 * @description 邮箱验证码上岛 Hook：轮询收件箱发现新邮件，提取验证码并上岛展示。
 * @author 鸡哥
 */

import { useEffect, useRef, useState } from 'react';
import { SvgIcon } from '../../utils/SvgIcon';
import {
  fetchInbox,
  isAccountConfigured,
  readMailAccountState,
} from '../states/maxExpand/components/mail/utils/mailUtils';
import { extractVerificationCodeFromMail } from '../states/notification/utils/verificationCodeHelpers';
import type { MailAccountConfig, MailInboxItem } from '../states/maxExpand/components/mail/types/mailTypes';
import type { MailCodeCandidate } from '../../../tauri/types/mail';
import type { NotificationData } from '../../store/types';

/** 邮箱验证码上岛开关存储键名 */
const MAIL_VERIFICATION_CODE_ENABLED_STORE_KEY = 'mail-verification-code-enabled';

/** 收件箱轮询兜底间隔（毫秒）：IDLE 推送为主，轮询仅防服务器不支持/断线。 */
const MAIL_CODE_POLL_INTERVAL_MS = 60 * 1000;

/** 每次轮询拉取的邮件数量上限 */
const MAIL_CODE_POLL_LIMIT = 5;

/** 已处理 UID 基线容量上限，超出后按当前收件箱重建 */
const MAIL_CODE_BASELINE_LIMIT = 400;

/** 单账户 UID 基线（含邮箱代次，防止 UIDVALIDITY 变化后误判） */
interface MailUidBaseline {
  validity: string;
  uids: Set<string>;
}

interface UseMailVerificationCodeWatcherOptions {
  t: (key: string, options?: Record<string, unknown>) => string;
  setNotificationRef: React.MutableRefObject<(data: NotificationData) => void>;
}

/**
 * 轮询邮箱收件箱，识别新邮件中的验证码并上岛（支持岛上一键复制）。
 * @param options - 通知文案与上岛入口。
 */
export default function useMailVerificationCodeWatcher(options: UseMailVerificationCodeWatcherOptions): void {
  const { t, setNotificationRef } = options;
  const [enabled, setEnabled] = useState<boolean>(false);
  const baselinesRef = useRef(new Map<string, MailUidBaseline>());
  const inFlightRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    window.api.storeRead(MAIL_VERIFICATION_CODE_ENABLED_STORE_KEY).then((value) => {
      if (cancelled) return;
      if (typeof value === 'boolean') setEnabled(value);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    if (!window.api?.mailInboxList || !window.api?.mailMessageGet) return;

    const tick = (): void => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      void (async () => {
        try {
          const state = await readMailAccountState();
          for (const account of state.accounts) {
            if (!isAccountConfigured(account)) continue;
            await pollAccount(account, baselinesRef.current, t, setNotificationRef);
          }
        } catch {
          // 轮询失败静默跳过，等待下一轮。
        } finally {
          inFlightRef.current = false;
        }
      })();
    };

    tick();
    const timer = setInterval(tick, MAIL_CODE_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [enabled, t, setNotificationRef]);

  // IDLE 推送：新邮件即时上岛；轮询兜底覆盖服务器不支持 IDLE 或断线的场景。
  useEffect(() => {
    if (!enabled) return;
    const unsubscribe = window.api?.onMailCodeCandidate?.((candidate) => {
      presentCandidate(candidate, baselinesRef.current, t, setNotificationRef);
    });
    let cancelled = false;
    void readMailAccountState().then((state) => {
      if (cancelled) return;
      for (const account of state.accounts) {
        if (!isAccountConfigured(account)) continue;
        window.api?.mailCodeIdleEnable?.({ ...account }).catch(() => {});
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe?.();
      window.api?.mailCodeIdleDisable?.().catch(() => {});
    };
  }, [enabled, t, setNotificationRef]);
}

/**
 * 处理 IDLE 推送的新邮件候选：基线去重后提取验证码上岛。
 * @param candidate - Rust 端推送的新邮件（正文已解码）
 * @param baselines - 各账户 UID 基线
 * @param t - 翻译函数
 * @param setNotificationRef - 上岛入口
 */
function presentCandidate(
  candidate: MailCodeCandidate,
  baselines: Map<string, MailUidBaseline>,
  t: (key: string, options?: Record<string, unknown>) => string,
  setNotificationRef: React.MutableRefObject<(data: NotificationData) => void>,
): void {
  const baseline = baselines.get(candidate.emailAddress);
  if (baseline && baseline.validity === candidate.uidValidity && baseline.uids.has(candidate.uid)) return;
  // Rust 端 last_uid 已排除历史邮件：无基线（推送先于轮询启动）也是新邮件。
  if (baseline) {
    baseline.uids.add(candidate.uid);
  }
  const code = extractVerificationCodeFromMail(candidate.subject, candidate.body);
  if (!code) return;
  setNotificationRef.current({
    title: t('notification.verificationCode.title', { defaultValue: '邮箱验证码' }),
    body: candidate.subject,
    icon: SvgIcon.MAIL,
    type: 'verification-code',
    verificationCode: code,
  });
}

/**
 * 轮询单个账户的收件箱：新邮件提取验证码并上岛
 * @param account - 邮箱账户配置
 * @param baselines - 各账户 UID 基线（模块内跨轮次共享）
 * @param t - 翻译函数
 * @param setNotificationRef - 上岛入口
 */
async function pollAccount(
  account: MailAccountConfig,
  baselines: Map<string, MailUidBaseline>,
  t: (key: string, options?: Record<string, unknown>) => string,
  setNotificationRef: React.MutableRefObject<(data: NotificationData) => void>,
): Promise<void> {
  const items = await fetchInbox(account, MAIL_CODE_POLL_LIMIT, '');
  if (!items?.length) return;

  const validity = items[0].uidValidity ?? '';
  // 基线键与 IDLE 推送的 emailAddress 对齐，两条路径共享同一份去重状态。
  const baseline = baselines.get(account.emailAddress);
  if (!baseline || baseline.validity !== validity) {
    // 首次轮询或邮箱代次变化：只建立基线，历史邮件不上岛。
    baselines.set(account.emailAddress, {
      validity,
      uids: new Set(items.map((item) => item.uid)),
    });
    return;
  }

  const fresh = items.filter((item) => !baseline.uids.has(item.uid));
  if (!fresh.length) return;

  for (const item of fresh) {
    baseline.uids.add(item.uid);
  }
  if (baseline.uids.size > MAIL_CODE_BASELINE_LIMIT) {
    baselines.set(account.emailAddress, { validity, uids: new Set(items.map((item) => item.uid)) });
  }

  // 逐封拉正文提取验证码，只上岛最新一封命中（同轮多封时旧的会被新的覆盖）。
  for (const item of fresh) {
    const code = await extractCodeFromMessage(account, item, validity);
    if (code) {
      setNotificationRef.current({
        title: t('notification.verificationCode.title', { defaultValue: '邮箱验证码' }),
        body: item.subject,
        icon: SvgIcon.MAIL,
        type: 'verification-code',
        verificationCode: code,
      });
      return;
    }
  }
}

/**
 * 拉取单封邮件正文并提取验证码
 * @param account - 邮箱账户配置
 * @param item - 邮件摘要
 * @param validity - 邮箱代次
 * @returns 验证码，未识别返回 null
 */
async function extractCodeFromMessage(
  account: MailAccountConfig,
  item: MailInboxItem,
  validity: string,
): Promise<string | null> {
  // 主题已含验证码时无需拉正文，否则拉正文提取。
  const quick = extractVerificationCodeFromMail(item.subject, '');
  if (quick) return quick;

  try {
    const detail = await window.api?.mailMessageGet?.({
      emailAddress: account.emailAddress,
      imapHost: account.imapHost,
      imapPort: account.imapPort,
      imapSecure: account.imapSecure,
      authUser: account.authUser,
      authSecret: account.authSecret,
    }, item.uid, validity);
    if (!detail?.ok) return null;
    const body = detail.items?.[0]?.body ?? '';
    return extractVerificationCodeFromMail(item.subject, body);
  } catch {
    return null;
  }
}
