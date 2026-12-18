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
 * @file sessionRecoveryFailures.test.ts
 * @description 真实会话恢复流程的本地存储失败、三个持久化读取拒绝与 token 更新事件测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootstrapAuthSession, refreshAuthSession, updateSessionToken } from '../index';
import { LOCAL_SESSION_TOKEN, USER_ACCOUNT_LOGOUT_MARKER_KEY, USER_ACCOUNT_PROFILE_STORAGE_KEY, USER_ACCOUNT_TOKEN_STORAGE_KEY } from '../../userAccount';

const service = vi.hoisted(() => vi.fn());
vi.mock('../../../api/user/userAccountApi', () => ({ fetchUserProfile: service }));
const get = vi.fn();
const set = vi.fn();
const remove = vi.fn();
const read = vi.fn();
const write = vi.fn();
beforeEach(() => {
  service.mockReset().mockResolvedValue({ ok: false, code: 500 });
  get.mockReset().mockReturnValue(null);
  set.mockReset();
  remove.mockReset();
  read.mockReset().mockResolvedValue(null);
  write.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('localStorage', { getItem: get, setItem: set, removeItem: remove });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { api: { storeRead: read, storeWrite: write } }));
});
afterEach(() => vi.unstubAllGlobals());

describe('session recovery boundary failures', () => {
  it('falls back to the local synthetic session when all store reads reject', async () => {
    read.mockRejectedValue(new Error('read IPC unavailable'));
    // 本地合成会话：marker 读取失败后 readLocalToken 兜底合成 token，不再尝试其余持久化读取。
    await expect(bootstrapAuthSession()).resolves.toBe(LOCAL_SESSION_TOKEN);
    expect(read).toHaveBeenCalledTimes(1);
    expect(service).not.toHaveBeenCalled();
  });
  it('recovers from local profile read failure without replacing a valid local token', async () => {
    get.mockImplementation((key: string) => {
      if (key === USER_ACCOUNT_TOKEN_STORAGE_KEY) return 'local-token';
      throw new Error('profile unavailable');
    });
    await expect(bootstrapAuthSession()).resolves.toBe('local-token');
    expect(read).toHaveBeenCalledWith(USER_ACCOUNT_PROFILE_STORAGE_KEY);
    expect(service).not.toHaveBeenCalled();
  });
  it('writes and clears session token through the real persistence implementation', () => {
    updateSessionToken('new-token');
    expect(set).toHaveBeenCalledWith(USER_ACCOUNT_TOKEN_STORAGE_KEY, 'new-token');
    updateSessionToken(null);
    expect(remove).toHaveBeenCalledWith(USER_ACCOUNT_TOKEN_STORAGE_KEY);
  });
  it('restores a persisted profile through the real local writer when a real local token exists', async () => {
    const profile = { username: 'user', email: 'user@example.com', avatar: null, gender: 'undisclosed', genderCustom: null, birthday: null, createdAt: 'date' };
    get.mockImplementation((key: string) => key === USER_ACCOUNT_TOKEN_STORAGE_KEY ? 'local-token' : null);
    read.mockResolvedValueOnce(null).mockResolvedValueOnce(profile);
    await bootstrapAuthSession();
    expect(set).toHaveBeenCalledWith(USER_ACCOUNT_PROFILE_STORAGE_KEY, JSON.stringify(profile));
    expect(service).not.toHaveBeenCalled();
  });
  it('clears expired 4011 credentials through both real persistence writers', async () => {
    get.mockImplementation((key: string) => key === USER_ACCOUNT_TOKEN_STORAGE_KEY ? 'expired-token' : 'cached-profile');
    service.mockResolvedValueOnce({ ok: false, code: 4011 });
    const token = await bootstrapAuthSession();
    await refreshAuthSession(token);
    expect(remove).toHaveBeenCalledWith(USER_ACCOUNT_TOKEN_STORAGE_KEY);
    expect(remove).toHaveBeenCalledWith(USER_ACCOUNT_PROFILE_STORAGE_KEY);
  });
  it('restores persisted credentials before a pending profile request and refreshes them later', async () => {
    const profile = { username: 'cached', email: 'cached@example.com' };
    const freshProfile = { ...profile, username: 'fresh' };
    const values = new Map<string, string>([[USER_ACCOUNT_TOKEN_STORAGE_KEY, 'persisted-token']]);
    get.mockImplementation((key: string) => values.get(key) ?? null);
    set.mockImplementation((key: string, value: string) => values.set(key, value));
    read.mockImplementation((key: string) => {
      if (key === USER_ACCOUNT_PROFILE_STORAGE_KEY) return Promise.resolve(profile);
      return Promise.resolve(false);
    });
    const pending = Promise.withResolvers<{ ok: boolean; code: number; data: typeof profile }>();
    service.mockReturnValue(pending.promise);

    const token = await bootstrapAuthSession();
    expect(token).toBe('persisted-token');
    expect(values.get(USER_ACCOUNT_PROFILE_STORAGE_KEY)).toBe(JSON.stringify(profile));
    expect(service).not.toHaveBeenCalled();

    const refresh = refreshAuthSession(token);
    expect(service).toHaveBeenCalledExactlyOnceWith('persisted-token');
    expect(values.get(USER_ACCOUNT_PROFILE_STORAGE_KEY)).toBe(JSON.stringify(profile));
    pending.resolve({ ok: true, code: 200, data: freshProfile });
    await refresh;
    expect(values.get(USER_ACCOUNT_PROFILE_STORAGE_KEY)).toBe(JSON.stringify(freshProfile));
  });

  it('keeps the local synthetic session when another window logs out during the marker read（本地会话模式）', async () => {
    const values = new Map<string, string>();
    get.mockImplementation((key: string) => values.get(key) ?? null);
    set.mockImplementation((key: string, value: string) => values.set(key, value));
    remove.mockImplementation((key: string) => values.delete(key));
    const marker = Promise.withResolvers<unknown>();
    read.mockImplementation((key: string) => key === USER_ACCOUNT_LOGOUT_MARKER_KEY
      ? marker.promise : Promise.resolve(false));
    const bootstrap = bootstrapAuthSession();
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith(USER_ACCOUNT_LOGOUT_MARKER_KEY));
    // 另一窗口显式退出登录：写入 marker 并清除共享 token。
    marker.resolve(true);
    // 本地合成会话：logout 不再导致未登录，bootstrap 兜底合成 token，且不写任何凭据。
    await expect(bootstrap).resolves.toBe(LOCAL_SESSION_TOKEN);
    expect(set).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['new-token', null])('preserves a newer local session update to %s while bootstrap awaits the marker', async (nextToken) => {
    const values = new Map<string, string>();
    get.mockImplementation((key: string) => values.get(key) ?? null);
    set.mockImplementation((key: string, value: string) => values.set(key, value));
    remove.mockImplementation((key: string) => values.delete(key));
    const marker = Promise.withResolvers<boolean>();
    read.mockReturnValueOnce(marker.promise);
    const bootstrap = bootstrapAuthSession();
    updateSessionToken(nextToken);
    set.mockClear();
    marker.resolve(false);
    // 更新为真实 token 时返回新 token；更新为 null 时兜底本地合成会话 token。
    await expect(bootstrap).resolves.toBe(nextToken ?? LOCAL_SESSION_TOKEN);
    expect(set).not.toHaveBeenCalled();
  });

  it('restores only the local token cache without clearing the shared logout marker', async () => {
    const values = new Map<string, string>([
      [USER_ACCOUNT_TOKEN_STORAGE_KEY, 'persisted-token'],
      [USER_ACCOUNT_PROFILE_STORAGE_KEY, '{}'],
    ]);
    get.mockImplementation((key: string) => values.get(key) ?? null);
    set.mockImplementation((key: string, value: string) => values.set(key, value));
    read.mockImplementation(() => Promise.resolve(false));
    await expect(bootstrapAuthSession()).resolves.toBe('persisted-token');
    expect(write).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalledWith(USER_ACCOUNT_LOGOUT_MARKER_KEY, false);
  });

  it.each(['marker', 'profile'] as const)('keeps newer credentials when the persisted %s read resolves late', async (phase) => {
    const values = new Map<string, string>([[USER_ACCOUNT_TOKEN_STORAGE_KEY, 'old-token']]);
    get.mockImplementation((key: string) => values.get(key) ?? null);
    set.mockImplementation((key: string, value: string) => values.set(key, value));
    remove.mockImplementation((key: string) => values.delete(key));
    const pending = Promise.withResolvers<unknown>();
    let waiting = false;
    read.mockImplementation((key: string) => {
      if ((phase === 'marker' && key === USER_ACCOUNT_LOGOUT_MARKER_KEY)
        || (phase === 'profile' && key === USER_ACCOUNT_PROFILE_STORAGE_KEY)) {
        waiting = true;
        return pending.promise;
      }
      return Promise.resolve(false);
    });
    const bootstrap = bootstrapAuthSession();
    await vi.waitFor(() => expect(waiting).toBe(true));
    updateSessionToken('new-token');
    set.mockClear();
    write.mockClear();
    pending.resolve(phase === 'profile' ? { username: 'old-user' } : false);
    await expect(bootstrap).resolves.toBe('new-token');
    expect(values.get(USER_ACCOUNT_TOKEN_STORAGE_KEY)).toBe('new-token');
    expect(set).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});
