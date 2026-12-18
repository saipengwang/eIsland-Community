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
 * @file notificationSettingsInteractions.test.ts
 * @description 通知设置实际读取类型边界、异步取消及两个开关失败回滚回归。
 * @author 鸡哥
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotificationSettingsPage from '../notificationSettingsPage';
import { elementProps, elements, invoke } from '../../../../../../../../test/elementHarness';
import { renderWithHooks, resetLifecycle, runEffects, unmountHooks } from './themeHookHarness';
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  ...(await import('../../../../../../../../test/elementHarness')).hookMocks,
  ...(await import('./themeHookHarness')).lifecycleHooks
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key
  })
}));
const api = {
  storeRead: vi.fn<() => Promise<unknown>>(),
  storeWrite: vi.fn<(key: string, value: unknown) => Promise<void>>()
};
/**
 * 执行实际通知设置组件。
 * @returns 实际元素树。
 */
function render() {
  return renderWithHooks(() => NotificationSettingsPage());
}
/**
 * 收集实际通知开关。
 * @returns 当前五个实际输入。
 */
function inputs() {
  return elements(render()).filter((node) => node.type === 'input');
}
/**
 * 生成与输入数量一致的默认值列表：仅第一个开关默认开启。
 * @param value - 全量覆盖时使用的布尔值。
 * @returns 与开关顺序对应的勾选状态列表。
 */
function expected(value: unknown): boolean[] {
  return typeof value === 'boolean'
    ? [value, value, value, value, value]
    : [true, false, false, false, false];
}
/**
 * 等待服务与失败回滚队列。
 * @returns 当前队列完成。
 */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
beforeEach(() => {
  resetLifecycle();
  vi.resetAllMocks();
  api.storeRead.mockResolvedValue(undefined);
  api.storeWrite.mockResolvedValue(undefined);
  vi.stubGlobal('window', {
    api
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});
describe('真实通知配置加载与取消', () => {
  it.each([true, false, 42])('保存值%o仅布尔覆盖默认', async (value) => {
    api.storeRead.mockResolvedValue(value);
    render();
    runEffects();
    await settle();
    expect(inputs().map((node) => elementProps(node).checked)).toEqual(expected(value));
    expect(api.storeRead).toHaveBeenCalledTimes(5);
  });
  it('读取拒绝保留默认状态', async () => {
    api.storeRead.mockRejectedValue(new Error('offline'));
    render();
    runEffects();
    await settle();
    expect(inputs().map((node) => elementProps(node).checked)).toEqual(expected(undefined));
  });
  it('卸载后迟到值不改变任何开关', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    api.storeRead.mockReturnValue(new Promise((done) => {
      resolve = done;
    }));
    render();
    runEffects();
    unmountHooks();
    resolve(false);
    await settle();
    expect(inputs().map((node) => elementProps(node).checked)).toEqual(expected(undefined));
  });
});
describe('两个实际开关写入与失败回滚', () => {
  it.each([true, false])('保存失败=%s时恢复前值或保留新值', async (failure) => {
    if (failure) api.storeWrite.mockRejectedValue(new Error('offline'));
    const [sound, agent, wechat, qq, mailCode] = inputs();
    invoke(sound, 'onChange', {
      target: {
        checked: false
      }
    });
    invoke(agent, 'onChange', {
      target: {
        checked: true
      }
    });
    invoke(wechat, 'onChange', {
      target: {
        checked: true
      }
    });
    invoke(qq, 'onChange', {
      target: {
        checked: true
      }
    });
    invoke(mailCode, 'onChange', {
      target: {
        checked: true
      }
    });
    expect(inputs().map((node) => elementProps(node).checked)).toEqual([false, true, true, true, true]);
    expect(api.storeWrite).toHaveBeenCalledWith('notification-sound-enabled', false);
    expect(api.storeWrite).toHaveBeenCalledWith('agent-notification-enabled', true);
    expect(api.storeWrite).toHaveBeenCalledWith('wechat-notification-enabled', true);
    expect(api.storeWrite).toHaveBeenCalledWith('qq-notification-enabled', true);
    expect(api.storeWrite).toHaveBeenCalledWith('mail-verification-code-enabled', true);
    await settle();
    expect(inputs().map((node) => elementProps(node).checked)).toEqual(failure ? [true, false, false, false, false] : [false, true, true, true, true]);
  });
});
