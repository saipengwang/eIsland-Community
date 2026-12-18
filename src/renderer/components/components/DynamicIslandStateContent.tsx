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
 * @file DynamicIslandStateContent.tsx
 * @description 灵动岛状态内容路由组件。
 * @author 鸡哥
 */

import NotificationContent from '../states/notification/notificationContent';
import { ExpandedContent } from '../states/expand';
import MaxExpandContent from '../states/maxExpand/maxExpandContent';
import LyricsContent from '../states/lyrics/lyricsContent';
import LyricsTranslationContent from '../states/lyricsTranslation/lyricsTranslationContent';
import VideoContent from '../states/video/videoContent';
import GuideContent from '../states/guide/guideContent';
import QuestionnaireContent from '../states/questionnaire';
import AnnouncementContent from '../states/announcement/announcementContent';
import AgentVoiceInputContent from '../states/agentVoiceInput/agentVoiceInputContent';
import AgentContent from '../states/agent/agentContent';
import SttContent from '../states/stt/sttContent';
import CliContent from '../states/cli';
import MusicProvidersLoginContent from '../states/musicProvidersLogin';
import FileTransferContent from '../states/fileTransfer';
import { IdleClockContent, HoverClockContent } from './islandClockContent';
import type { NotificationData, WeatherData } from '../../store/types';
import type { JSX } from 'react';
import type { IslandState } from '../hooks/useDynamicIslandShell';

interface DynamicIslandStateContentProps {
  state: IslandState;
  weather: WeatherData;
  timerState: 'idle' | 'running' | 'paused';
  remainingSeconds: number;
  pomodoroRunning: boolean;
  pomodoroRemaining: number;
  notification: NotificationData;
}

/**
 * 根据当前灵动岛状态渲染对应的内容组件。
 *
 * @param props - 状态内容渲染参数
 * @param props.state - 灵动岛当前状态
 * @param props.weather - 天气数据，供待机时钟内容展示
 * @param props.timerState - 计时器运行状态（空闲/运行/暂停）
 * @param props.remainingSeconds - 计时器剩余秒数
 * @param props.pomodoroRunning - 番茄钟是否正在运行
 * @param props.pomodoroRemaining - 番茄钟剩余秒数
 * @param props.notification - 通知数据，供通知状态内容展示
 * @returns 对应状态的内容节点；无匹配时返回 null。
 */
export default function DynamicIslandStateContent({
  state,
  weather,
  timerState,
  remainingSeconds,
  pomodoroRunning,
  pomodoroRemaining,
  notification,
}: DynamicIslandStateContentProps): JSX.Element | null {
  if (state === 'idle') {
    return (
      <IdleClockContent weather={weather}
        timerState={timerState}
        remainingSeconds={remainingSeconds}
        pomodoroRunning={pomodoroRunning}
        pomodoroRemaining={pomodoroRemaining}
      />
    );
  }

  if (state === 'hover') {
    return (
      <HoverClockContent
      />
    );
  }

  if (state === 'expanded') return <ExpandedContent />;

  if (state === 'video') return <VideoContent />;

  if (state === 'notification') {
    return (
      <NotificationContent title={notification.title}
        body={notification.body}
        icon={notification.icon}
        type={notification.type}
        cliProvider={notification.cliProvider}
        sourceAppId={notification.sourceAppId}
        updateVersion={notification.updateVersion}
        updateSourceLabel={notification.updateSourceLabel}
        weatherAlertTime={notification.weatherAlertTime}
        startupUpdateSource={notification.startupUpdateSource}
        startupUpdateResolvedUrl={notification.startupUpdateResolvedUrl}
        urls={notification.urls}
        breakReminderItemId={notification.breakReminderItemId}
        verificationCode={notification.verificationCode}
        agentName={notification.agentName}
        mergedCount={notification.mergedCount}
      />
    );
  }

  if (state === 'maxExpand') return <MaxExpandContent />;
  if (state === 'lyrics') return <LyricsContent />;
  if (state === 'lyricsTranslation') return <LyricsTranslationContent />;
  if (state === 'guide') return <GuideContent />;
  if (state === 'musicProvidersLogin') return <MusicProvidersLoginContent />;
  if (state === 'fileTransfer') return <FileTransferContent />;
  if (state === 'announcement') return <AnnouncementContent />;
  if (state === 'questionnaire') return <QuestionnaireContent />;
  if (state === 'agentVoiceInput') return <AgentVoiceInputContent />;
  if (state === 'agent') return <AgentContent />;
  if (state === 'stt') return <SttContent />;
  if (state === 'cli') return <CliContent />;

  return null;
}
