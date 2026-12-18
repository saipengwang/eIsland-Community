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
 * @file index.test.ts
 * @description 登录会话失效、清理与跨窗口同步测试。
 * @author 鸡哥
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';

import { LOCAL_SESSION_TOKEN } from '../../userAccount';
import { updateSessionToken, bootstrapAuthSession, refreshAuthSession } from '../index';

const {
  fetchUserProfileMock,
  readLocalTokenMock,
  writeLocalTokenMock,
  writeLocalProfileMock,
} = vi.hoisted(() => ({
  fetchUserProfileMock: vi.fn(),
  readLocalTokenMock: vi.fn(),
  writeLocalTokenMock: vi.fn(),
  writeLocalProfileMock: vi.fn(),
}));

vi.mock('../../../api/user/userAccountApi', () => ({
  fetchUserProfile: fetchUserProfileMock,
}));

vi.mock('../../userAccount', () => ({
  LOCAL_SESSION_TOKEN: 'eisland-local.test',
  USER_ACCOUNT_LOGOUT_MARKER_KEY: 'user-account-logout-marker',
  USER_ACCOUNT_PROFILE_STORAGE_KEY: 'user-account-profile',
  USER_ACCOUNT_TOKEN_STORAGE_KEY: 'user-account-token',
  readLocalToken: readLocalTokenMock,
  readLocalSessionRevision: () => null,
  writeLocalToken: writeLocalTokenMock,
  writeLocalProfile: writeLocalProfileMock,
}));

describe('authSession', () => {
  let storeReadMock: ReturnType<typeof vi.fn>;
  let localStorageGetItemMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();

    storeReadMock = vi.fn().mockResolvedValue(null);
    localStorageGetItemMock = vi.fn().mockReturnValue(null);

    Object.defineProperty(globalThis, 'window', {
      value: { api: { storeRead: storeReadMock } },
      writable: true,
      configurable: true,
    });

    Object.defineProperty(globalThis, 'localStorage', {
      value: { getItem: localStorageGetItemMock },
      writable: true,
      configurable: true,
    });
  });

  it('updateSessionToken calls writeLocalToken', () => {
    updateSessionToken('test-token');
    expect(writeLocalTokenMock).toHaveBeenCalledWith('test-token');

    updateSessionToken(null);
    expect(writeLocalTokenMock).toHaveBeenCalledWith(null);
  });

  describe('bootstrapAuthSession', () => {
    it('falls back to the local synthetic session when logout marker is true（本地会话模式）', async () => {
      storeReadMock.mockResolvedValueOnce(true);
      readLocalTokenMock.mockReturnValue(LOCAL_SESSION_TOKEN);

      await expect(bootstrapAuthSession()).resolves.toBe(LOCAL_SESSION_TOKEN);

      expect(readLocalTokenMock).toHaveBeenCalled();
      expect(fetchUserProfileMock).not.toHaveBeenCalled();
    });

    it('restores persisted token when no local token is available', async () => {
      storeReadMock
        .mockResolvedValueOnce(null)   // logout marker
        .mockResolvedValueOnce('persisted-token'); // persisted token
      readLocalTokenMock.mockReturnValue(null);
      localStorageGetItemMock.mockReturnValue(null);
      storeReadMock.mockResolvedValue(null); // profile storeRead
      writeLocalTokenMock.mockImplementationOnce(() => readLocalTokenMock.mockReturnValue('persisted-token'));
      fetchUserProfileMock.mockResolvedValue({ ok: true, code: 200, message: '', data: null });

      await expect(bootstrapAuthSession()).resolves.toBe('persisted-token');

      expect(writeLocalTokenMock).toHaveBeenCalledWith('persisted-token', false);
      expect(fetchUserProfileMock).not.toHaveBeenCalled();
    });

    it('falls back to readLocalToken when no token is available（本地合成会话兜底）', async () => {
      storeReadMock.mockResolvedValue(null);
      readLocalTokenMock.mockReturnValue(null);
      localStorageGetItemMock.mockReturnValue(null);

      await expect(bootstrapAuthSession()).resolves.toBeNull();

      // 新语义：无 token 时兜底调用 readLocalToken（真实实现会返回本地合成会话 token）。
      expect(readLocalTokenMock).toHaveBeenCalled();
      expect(fetchUserProfileMock).not.toHaveBeenCalled();
    });

    it('returns the local synthetic session token directly from readLocalToken', async () => {
      storeReadMock.mockResolvedValue(null);
      readLocalTokenMock.mockReturnValue(LOCAL_SESSION_TOKEN);

      await expect(bootstrapAuthSession()).resolves.toBe(LOCAL_SESSION_TOKEN);

      // 合成会话 token 直接返回，跳过持久化恢复且不发起资料请求。
      expect(writeLocalTokenMock).not.toHaveBeenCalled();
      expect(fetchUserProfileMock).not.toHaveBeenCalled();
    });
  });

  describe('refreshAuthSession', () => {
    it('skips fetching and keeps the session for the local synthetic token', async () => {
      readLocalTokenMock.mockReturnValue(LOCAL_SESSION_TOKEN);

      await refreshAuthSession(LOCAL_SESSION_TOKEN);

      // 本地合成会话不发服务器请求，也不清理会话。
      expect(fetchUserProfileMock).not.toHaveBeenCalled();
      expect(writeLocalTokenMock).not.toHaveBeenCalled();
      expect(writeLocalProfileMock).not.toHaveBeenCalled();
    });

    it('writes profile when fetchUserProfile succeeds', async () => {
      const profile = { username: 'test', email: 'test@example.com' };
      storeReadMock.mockResolvedValue(null);
      readLocalTokenMock.mockReturnValue('my-token');
      localStorageGetItemMock.mockReturnValue('cached-profile');
      fetchUserProfileMock.mockResolvedValue({ ok: true, code: 200, message: '', data: profile });

      await refreshAuthSession('my-token');

      expect(fetchUserProfileMock).toHaveBeenCalledWith('my-token');
      expect(writeLocalProfileMock).toHaveBeenCalledWith(profile);
    });

    it('clears session when fetchUserProfile returns 401', async () => {
      storeReadMock.mockResolvedValue(null);
      readLocalTokenMock.mockReturnValue('expired-token');
      localStorageGetItemMock.mockReturnValue('cached');
      fetchUserProfileMock.mockResolvedValue({ ok: false, code: 401, message: 'Unauthorized' });

      await refreshAuthSession('expired-token');

      expect(writeLocalTokenMock).toHaveBeenCalledWith(null);
      expect(writeLocalProfileMock).toHaveBeenCalledWith(null);
    });

    it('does NOT clear session when fetchUserProfile fails with non-401 error', async () => {
      storeReadMock.mockResolvedValue(null);
      readLocalTokenMock.mockReturnValue('valid-token');
      localStorageGetItemMock.mockReturnValue('cached');
      fetchUserProfileMock.mockResolvedValue({ ok: false, code: 500, message: 'Server Error' });

      await refreshAuthSession('valid-token');

      expect(writeLocalTokenMock).not.toHaveBeenCalledWith(null);
      expect(writeLocalProfileMock).not.toHaveBeenCalledWith(null);
    });

    it.each([null, 'old-token'])('skips fetching for a missing or replaced token: %s', async (token) => {
      readLocalTokenMock.mockReturnValue('current-token');
      await refreshAuthSession(token);
      expect(fetchUserProfileMock).not.toHaveBeenCalled();
    });
    it('contains network rejection and preserves cached credentials', async () => {
      readLocalTokenMock.mockReturnValue('cached-token');
      fetchUserProfileMock.mockRejectedValueOnce(new Error('offline'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await expect(refreshAuthSession('cached-token')).resolves.toBeUndefined();
      expect(writeLocalTokenMock).not.toHaveBeenCalled();
      expect(writeLocalProfileMock).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledOnce();
    });
    it.each([
      { nextToken: null, result: { ok: true, code: 200, data: { username: 'old-user' } } },
      { nextToken: 'new-token', result: { ok: true, code: 200, data: { username: 'old-user' } } },
      { nextToken: 'new-token', result: { ok: false, code: 401 } },
      { nextToken: 'new-token', result: { ok: false, code: 4011 } },
    ])('ignores a late $result.code response after token changes to $nextToken', async ({ nextToken, result }) => {
      const pending = Promise.withResolvers<typeof result>();
      readLocalTokenMock.mockReturnValue('old-token');
      fetchUserProfileMock.mockReturnValueOnce(pending.promise);
      const refresh = refreshAuthSession('old-token');
      readLocalTokenMock.mockReturnValue(nextToken);
      pending.resolve(result);
      await refresh;
      expect(writeLocalTokenMock).not.toHaveBeenCalled();
      expect(writeLocalProfileMock).not.toHaveBeenCalled();
    });
  });
});
