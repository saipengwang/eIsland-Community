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
 * @file dynamicIslandStateContent.test.ts
 * @description DynamicIslandStateContent 实际渲染分支、事件与边界输入测试。
 * @author 鸡哥
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DynamicIslandStateContent from '../dynamicIslandStateContent';
import { elementProps, resetState } from '../../test/elementHarness';
import type { ComponentProps } from 'react';
const props: Omit<ComponentProps<typeof DynamicIslandStateContent>, 'state'> = { weather: { temperature: 20, description: 'Clear', humidity: 50, windSpeed: 1, uvIndex: 1, iconCode: 0, forecast: [{ temperature: 20, description: 'Clear', temperatureMax: 25, temperatureMin: 15, windSpeed: 1, uvIndex: 1, precipitationProbability: 0, iconCode: 0 }, { temperature: 20, description: 'Clear', temperatureMax: 25, temperatureMin: 15, windSpeed: 1, uvIndex: 1, precipitationProbability: 0, iconCode: 0 }] }, timerState: 'paused', remainingSeconds: 20, pomodoroRunning: true, pomodoroRemaining: 60, notification: { title: 'Title', body: 'Body', type: 'default' } };
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  ...(await import('../../test/elementHarness')).hookMocks,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en-US', language: 'en-US', changeLanguage: vi.fn(() => Promise.resolve()) } }), initReactI18next: { type: '3rdParty', init: vi.fn() } }));
vi.mock('../islandClockContent', () => ({ IdleClockContent: Object.assign(vi.fn(), { displayName: 'IdleContent' }), HoverClockContent: Object.assign(vi.fn(), { displayName: 'HoverContent' }) }));
vi.mock('../../states/notification/notificationContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'NotificationContent' }) }));
vi.mock('../../states/expand', () => ({ ExpandedContent: Object.assign(vi.fn(), { displayName: 'ExpandedContent' }) }));
vi.mock('../../states/maxExpand/maxExpandContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'MaxExpandContent' }) }));
vi.mock('../../states/lyrics/lyricsContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'LyricsContent' }) }));
vi.mock('../../states/lyricsTranslation/lyricsTranslationContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'LyricsTranslationContent' }) }));
vi.mock('../../states/video/videoContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'VideoContent' }) }));
vi.mock('../../states/guide/guideContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'GuideContent' }) }));
vi.mock('../../states/questionnaire', () => ({ default: Object.assign(vi.fn(), { displayName: 'QuestionnaireContent' }) }));
vi.mock('../../states/announcement/announcementContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'AnnouncementContent' }) }));
vi.mock('../../states/agentVoiceInput/agentVoiceInputContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'AgentVoiceInputContent' }) }));
vi.mock('../../states/agent/agentContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'AgentContent' }) }));
vi.mock('../../states/stt/sttContent', () => ({ default: Object.assign(vi.fn(), { displayName: 'SttContent' }) }));
vi.mock('../../states/cli', () => ({ default: Object.assign(vi.fn(), { displayName: 'CliContent' }) }));
vi.mock('../../states/musicProvidersLogin', () => ({ default: Object.assign(vi.fn(), { displayName: 'MusicProvidersLoginContent' }) }));
vi.mock('../../states/fileTransfer', () => ({ default: Object.assign(vi.fn(), { displayName: 'FileTransferContent' }) }));
beforeEach(() => {
  vi.clearAllMocks();
  resetState();
});
afterEach(() => { vi.unstubAllGlobals(); });
describe('DynamicIslandStateContent', () => {
  it.each([['idle', 'IdleContent'], ['hover', 'HoverContent'], ['expanded', 'ExpandedContent'], ['notification', 'NotificationContent'], ['maxExpand', 'MaxExpandContent'], ['lyrics', 'LyricsContent'], ['lyricsTranslation', 'LyricsTranslationContent'], ['guide', 'GuideContent'], ['musicProvidersLogin', 'MusicProvidersLoginContent'], ['announcement', 'AnnouncementContent'], ['questionnaire', 'QuestionnaireContent'], ['agentVoiceInput', 'AgentVoiceInputContent'], ['agent', 'AgentContent'], ['stt', 'SttContent'], ['cli', 'CliContent']] as const)('routes %s to its matching %s component', (state, expected) => {
    const tree = DynamicIslandStateContent({ state, ...props });
    expect((tree?.type as unknown as {
      displayName: string;
    }).displayName).toBe(expected);
  });
  it.each(['login', 'register', 'resetPassword', 'setPassword', 'bindOAuth', 'bindEmail', 'payment'] as const)('removed auth and user-center state %s renders no page', (state) => {
    // 登录、注册与绑定等用户中心模块已删除，岛屿状态不再映射到任何内容组件。
    expect(DynamicIslandStateContent({ state: state as unknown as ComponentProps<typeof DynamicIslandStateContent>['state'], ...props })).toBeNull();
  });
  it('preserves idle timer values and notification payload fields', () => {
    expect(elementProps(DynamicIslandStateContent({ ...props, state: 'idle' }))).toMatchObject({ remainingSeconds: 20, timerState: 'paused', pomodoroRunning: true });
    expect(elementProps(DynamicIslandStateContent({ ...props, state: 'notification' }))).toMatchObject({ title: 'Title', body: 'Body', type: 'default' });
  });
});

it('renders no page for a damaged runtime state from the public store boundary', () => {
  const state = 'unknown-runtime-state' as ComponentProps<typeof DynamicIslandStateContent>['state'];
  expect(DynamicIslandStateContent({ state, ...props })).toBeNull();
});
