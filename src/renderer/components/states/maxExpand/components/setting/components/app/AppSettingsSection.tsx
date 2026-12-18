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
 * @file AppSettingsSection.tsx
 * @description 设置页面 - 应用设置区块
 * @author 鸡哥
 */

import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingsPageNavigationToggle } from '../settingsPageNavigation';
import LayoutPreviewSettingsPage from './components/layoutPreviewSettingsPage';
import ExpandLayoutSettingsPage from './components/expandLayoutSettingsPage';
import MaxExpandLayoutSettingsPage from './components/maxExpandLayoutSettingsPage';
import HideProcessSettingsPage from './components/hideProcessSettingsPage';
import PositionSettingsPage from './components/positionSettingsPage';
import ThemeSettingsPage from './components/themeSettingsPage';
import BehaviorSettingsPage from './components/behaviorSettingsPage';
import AnimationSettingsPage from './components/animationSettingsPage';
import LanguageSettingsPage from './components/languageSettingsPage';
import UrlParserSettingsPage from './components/urlParserSettingsPage';
import ClipboardHistorySettingsSection from './components/clipboardHistorySettingsSection';
import AlarmSettingsPage from './components/alarmSettingsPage';
import BreakReminderSettingsPage from './components/breakReminderSettingsPage';
import AutostartSettingsPage from './components/autostartSettingsPage';
import AlbumSettingsPage from './components/albumSettingsPage';
import SoundSettingsPage from './components/soundSettingsPage';
import NotificationSettingsPage from './components/notificationSettingsPage';
import PerformanceSettingsPage from './components/performanceSettingsPage';
import PerformanceMonitorSettingsPage from './components/performanceMonitorSettingsPage';
import ScreenshotSettingsPage from './components/screenshotSettingsPage';
import { AppSettingsPageDots } from './components/appSettingsPageDots';
import type { AppSettingsSectionProps } from './components/types';

/**
 * 渲染应用设置区块：按当前选中的子页面标识分发渲染对应的设置子页，
 * 并提供子页面导航（展开/收起切换与圆点分页）
 * @param root0 - 应用设置区块的全部入参（解构后按属性分发给各设置子页，具体含义见各属性说明）
 * @param root0.currentAppSettingsPageLabel - 当前应用设置子页面的显示标题，展示在区块标题栏副标题位置
 * @param root0.appSettingsPage - 当前激活的应用设置子页面标识，决定渲染哪个子设置页
 * @param root0.layoutConfig - 概览页左右两侧挂件的布局配置
 * @param root0.OverviewPreviewComponent - 概览布局预览组件，用于在布局设置页实时渲染布局效果
 * @param root0.overviewWidgetOptions - 概览挂件可选项列表，每项包含挂件类型值与显示标签
 * @param root0.overviewClockStyleOptions - 概览时钟样式可选项列表，每项包含样式值与显示标签
 * @param root0.updateLayout - 更新概览页指定侧（左/右）的挂件类型
 * @param root0.updateClockStyle - 更新概览页时钟样式
 * @param root0.updateGradientColor - 更新概览页渐变背景颜色值
 * @param root0.expandNavLayout - 扩展页导航布局配置
 * @param root0.updateExpandNavLayout - 更新扩展页导航布局配置
 * @param root0.maxExpandNavLayout - 全展开页导航布局配置
 * @param root0.updateMaxExpandNavLayout - 更新全展开页导航布局配置
 * @param root0.hideProcessFilter - 隐藏进程列表的筛选关键字
 * @param root0.setHideProcessFilter - 更新隐藏进程列表的筛选关键字
 * @param root0.refreshRunningProcesses - 刷新运行中窗口/进程列表
 * @param root0.hideProcessLoading - 运行中进程列表是否正在加载
 * @param root0.hideProcessList - 已配置隐藏的进程名列表
 * @param root0.toggleHideProcess - 切换指定进程名的隐藏状态
 * @param root0.runningProcesses - 当前运行中的窗口信息列表（含进程名、路径、图标等）
 * @param root0.hideProcessKeyword - 隐藏进程设置页的搜索关键字
 * @param root0.autoHideFullscreenWindows - 是否自动隐藏被全屏窗口覆盖的灵动岛
 * @param root0.setAutoHideFullscreenWindows - 设置自动隐藏全屏窗口遮挡的开关
 * @param root0.islandPositionOffset - 灵动岛相对锚点的位置偏移量（像素）
 * @param root0.islandPositionLocked - 灵动岛位置是否被锁定不可拖动
 * @param root0.onIslandPositionLockedChange - 灵动岛位置锁定状态变化回调
 * @param root0.applyIslandPositionOffset - 按给定 x、y 像素偏移量应用灵动岛位置
 * @param root0.islandPositionInput - 位置设置输入框中的 x、y 文本内容
 * @param root0.setIslandPositionInput - 更新位置设置输入框的 x、y 文本内容
 * @param root0.applyIslandPositionInput - 将输入框中的位置值应用到灵动岛实际位置
 * @param root0.islandPositionInputChanged - 输入框内容是否与当前生效位置不一致（存在未应用的改动）
 * @param root0.cancelIslandPositionInput - 放弃输入框改动并恢复为当前生效位置
 * @param root0.islandDisplaySelection - 当前选中的显示器标识
 * @param root0.islandDisplayOptions - 可选显示器列表，每项包含显示器 id 与显示名
 * @param root0.setIslandDisplaySelection - 切换灵动岛所在的显示器
 * @param root0.themeMode - 当前主题模式（深色/浅色/跟随系统）
 * @param root0.setThemeModeState - 更新主题模式状态
 * @param root0.applyThemeMode - 应用主题模式，可附带切换动画的屏幕坐标原点，异步完成切换
 * @param root0.standaloneMacControls - 是否启用 Mac 风格独立窗口控制按钮
 * @param root0.setStandaloneMacControls - 设置 Mac 风格独立窗口控制按钮的开关
 * @param root0.appLanguage - 当前应用界面语言
 * @param root0.applyAppLanguage - 应用并切换应用界面语言
 * @param root0.islandOpacity - 灵动岛不透明度
 * @param root0.applyIslandOpacity - 应用灵动岛不透明度到窗口显示
 * @param root0.opacitySaveTimerRef - 灵动岛不透明度防抖持久化保存的定时器引用
 * @param root0.setIslandOpacity - 更新灵动岛不透明度状态
 * @param root0.persistIslandOpacity - 将灵动岛不透明度持久化保存到配置
 * @param root0.autoDimEnabled - 是否启用闲置后自动变暗
 * @param root0.handleAutoDimEnabledChange - 处理自动变暗开关变化
 * @param root0.autoDimDelaySec - 触发自动变暗前的闲置时长（秒）
 * @param root0.handleAutoDimDelayChange - 处理自动变暗闲置时长变化
 * @param root0.outlineMode - 灵动岛轮廓增强模式（自动/始终增强/关闭）
 * @param root0.handleOutlineModeChange - 处理灵动岛轮廓增强模式变更
 * @param root0.expandLeaveIdle - 扩展页是否在闲置后自动收起
 * @param root0.setExpandLeaveIdle - 设置扩展页闲置自动收起的开关
 * @param root0.maxExpandLeaveIdle - 全展开页是否在闲置后自动收起
 * @param root0.setMaxExpandLeaveIdle - 设置全展开页闲置自动收起的开关
 * @param root0.clipboardUrlMonitorEnabled - 是否启用剪贴板 URL 监控解析
 * @param root0.setClipboardUrlMonitorEnabled - 设置剪贴板 URL 监控解析的开关
 * @param root0.clipboardUrlDetectMode - 剪贴板 URL 检测模式（仅 https / http 与 https / 仅域名）
 * @param root0.setClipboardUrlDetectMode - 设置剪贴板 URL 检测模式
 * @param root0.clipboardUrlBlacklist - 不参与 URL 解析提示的域名黑名单
 * @param root0.setClipboardUrlBlacklist - 更新 URL 解析域名黑名单
 * @param root0.clipboardUrlSuppressInFavorites - 已收藏链接是否抑制重复的 URL 解析提示
 * @param root0.setClipboardUrlSuppressInFavorites - 设置收藏链接抑制 URL 解析提示的开关
 * @param root0.autostartMode - 开机自启模式（关闭/启用/高优先级）
 * @param root0.setAutostartMode - 设置开机自启模式
 * @param root0.bgMediaType - 背景媒体类型（图片/视频/无）
 * @param root0.bgMediaPreviewUrl - 背景媒体预览地址，未设置背景时为空
 * @param root0.bgVideoFit - 背景视频填充方式（裁剪铺满/完整显示）
 * @param root0.setBgVideoFit - 更新背景视频填充方式状态
 * @param root0.bgVideoMuted - 背景视频是否静音
 * @param root0.setBgVideoMuted - 设置背景视频静音状态
 * @param root0.bgVideoLoop - 背景视频是否循环播放
 * @param root0.setBgVideoLoop - 设置背景视频循环播放的开关
 * @param root0.bgVideoVolume - 背景视频音量
 * @param root0.setBgVideoVolume - 设置背景视频音量
 * @param root0.bgVideoRate - 背景视频播放倍速
 * @param root0.setBgVideoRate - 设置背景视频播放倍速
 * @param root0.bgVideoHwDecode - 背景视频是否启用硬件解码
 * @param root0.setBgVideoHwDecode - 设置背景视频硬件解码的开关
 * @param root0.syncDesktopWallpaperOnBackgroundChange - 更换背景时是否同步更新桌面壁纸
 * @param root0.setSyncDesktopWallpaperOnBackgroundChange - 设置更换背景时同步桌面壁纸的开关
 * @param root0.bgImageOpacity - 背景图片不透明度
 * @param root0.bgImageBlur - 背景图片模糊度（像素）
 * @param root0.setBgImageOpacity - 更新背景图片不透明度状态
 * @param root0.setBgImageBlur - 更新背景图片模糊度状态
 * @param root0.applyBgOpacity - 应用背景不透明度到窗口显示
 * @param root0.applyBgBlur - 应用背景模糊度到窗口显示
 * @param root0.applyBgVideoFit - 应用背景视频填充方式
 * @param root0.applyBgVideoMuted - 应用背景视频静音状态
 * @param root0.applyBgVideoLoop - 应用背景视频循环播放设置
 * @param root0.applyBgVideoVolume - 应用背景视频音量
 * @param root0.applyBgVideoRate - 应用背景视频播放倍速
 * @param root0.applyBgVideoHwDecode - 应用背景视频硬件解码设置
 * @param root0.persistBgOpacity - 持久化保存背景不透明度配置
 * @param root0.persistBgBlur - 持久化保存背景模糊度配置
 * @param root0.persistBgVideoFit - 持久化保存背景视频填充方式配置
 * @param root0.persistBgVideoMuted - 持久化保存背景视频静音配置
 * @param root0.persistBgVideoLoop - 持久化保存背景视频循环播放配置
 * @param root0.persistBgVideoVolume - 持久化保存背景视频音量配置
 * @param root0.persistBgVideoRate - 持久化保存背景视频播放倍速配置
 * @param root0.persistBgVideoHwDecode - 持久化保存背景视频硬件解码配置
 * @param root0.bgOpacitySaveTimerRef - 背景不透明度防抖持久化保存的定时器引用
 * @param root0.bgBlurSaveTimerRef - 背景模糊度防抖持久化保存的定时器引用
 * @param root0.handleSelectBgImage - 打开文件选择器选择背景图片并应用
 * @param root0.handleSelectBgVideo - 打开文件选择器选择背景视频并应用
 * @param root0.handleClearBgImage - 清除当前设置的背景媒体
 * @param root0.handleSelectBuiltinBgImage - 应用内置背景图片，需传入图片地址与默认不透明度
 * @param root0.appSettingsPages - 应用设置子页面标识列表，决定页面导航的顺序与数量
 * @param root0.settingsTabLabels - 子页面标识到导航标签文本的映射
 * @param root0.setAppSettingsPage - 切换当前显示的应用设置子页面
 * @returns 应用设置区块的 JSX 元素
 */
export default function AppSettingsSection({
  currentAppSettingsPageLabel,
  appSettingsPage,
  layoutConfig,
  OverviewPreviewComponent,
  overviewWidgetOptions,
  overviewClockStyleOptions,
  updateLayout,
  updateClockStyle,
  updateGradientColor,
  expandNavLayout,
  updateExpandNavLayout,
  maxExpandNavLayout,
  updateMaxExpandNavLayout,

  hideProcessFilter,
  setHideProcessFilter,
  refreshRunningProcesses,
  hideProcessLoading,
  hideProcessList,
  toggleHideProcess,
  runningProcesses,
  hideProcessKeyword,
  autoHideFullscreenWindows,
  setAutoHideFullscreenWindows,

  islandPositionOffset,
  islandPositionLocked,
  onIslandPositionLockedChange,
  applyIslandPositionOffset,
  islandPositionInput,
  setIslandPositionInput,
  applyIslandPositionInput,
  islandPositionInputChanged,
  cancelIslandPositionInput,
  islandDisplaySelection,
  islandDisplayOptions,
  setIslandDisplaySelection,

  themeMode,
  setThemeModeState,
  applyThemeMode,
  standaloneMacControls,
  setStandaloneMacControls,
  appLanguage,
  applyAppLanguage,
  islandOpacity,
  applyIslandOpacity,
  opacitySaveTimerRef,
  setIslandOpacity,
  persistIslandOpacity,
  autoDimEnabled,
  handleAutoDimEnabledChange,
  autoDimDelaySec,
  handleAutoDimDelayChange,
  outlineMode,
  handleOutlineModeChange,

  expandLeaveIdle,
  setExpandLeaveIdle,
  maxExpandLeaveIdle,
  setMaxExpandLeaveIdle,
  clipboardUrlMonitorEnabled,
  setClipboardUrlMonitorEnabled,
  clipboardUrlDetectMode,
  setClipboardUrlDetectMode,
  clipboardUrlBlacklist,
  setClipboardUrlBlacklist,
  clipboardUrlSuppressInFavorites,
  setClipboardUrlSuppressInFavorites,

  autostartMode,
  setAutostartMode,

  bgMediaType,
  bgMediaPreviewUrl,
  bgVideoFit,
  setBgVideoFit,
  bgVideoMuted,
  setBgVideoMuted,
  bgVideoLoop,
  setBgVideoLoop,
  bgVideoVolume,
  setBgVideoVolume,
  bgVideoRate,
  setBgVideoRate,
  bgVideoHwDecode,
  setBgVideoHwDecode,
  syncDesktopWallpaperOnBackgroundChange,
  setSyncDesktopWallpaperOnBackgroundChange,
  bgImageOpacity,
  bgImageBlur,
  setBgImageOpacity,
  setBgImageBlur,
  applyBgOpacity,
  applyBgBlur,
  applyBgVideoFit,
  applyBgVideoMuted,
  applyBgVideoLoop,
  applyBgVideoVolume,
  applyBgVideoRate,
  applyBgVideoHwDecode,
  persistBgOpacity,
  persistBgBlur,
  persistBgVideoFit,
  persistBgVideoMuted,
  persistBgVideoLoop,
  persistBgVideoVolume,
  persistBgVideoRate,
  persistBgVideoHwDecode,
  bgOpacitySaveTimerRef,
  bgBlurSaveTimerRef,
  handleSelectBgImage,
  handleSelectBgVideo,
  handleClearBgImage,
  handleSelectBuiltinBgImage,
  appSettingsPages,
  settingsTabLabels,
  setAppSettingsPage,
}: AppSettingsSectionProps): ReactElement {
  const { t } = useTranslation();
  const [pageNavigationExpanded, setPageNavigationExpanded] = useState(false);

  const renderCurrentPage = (): ReactElement | null => {
    switch (appSettingsPage) {
      case 'layout-preview':
        return (
          <LayoutPreviewSettingsPage layoutConfig={layoutConfig}
            OverviewPreviewComponent={OverviewPreviewComponent}
            overviewWidgetOptions={overviewWidgetOptions}
            overviewClockStyleOptions={overviewClockStyleOptions}
            updateLayout={updateLayout}
            updateClockStyle={updateClockStyle}
            updateGradientColor={updateGradientColor}
          />
        );
      case 'maxexpand-layout':
        return (
          <MaxExpandLayoutSettingsPage maxExpandNavLayout={maxExpandNavLayout}
            updateMaxExpandNavLayout={updateMaxExpandNavLayout}
          />
        );
      case 'expand-layout':
        return (
          <ExpandLayoutSettingsPage expandNavLayout={expandNavLayout}
            updateExpandNavLayout={updateExpandNavLayout}
          />
        );
      case 'album':
        return <AlbumSettingsPage />;
      case 'hide-process-list':
        return (
          <HideProcessSettingsPage hideProcessFilter={hideProcessFilter}
            setHideProcessFilter={setHideProcessFilter}
            refreshRunningProcesses={refreshRunningProcesses}
            hideProcessLoading={hideProcessLoading}
            hideProcessList={hideProcessList}
            toggleHideProcess={toggleHideProcess}
            runningProcesses={runningProcesses}
            hideProcessKeyword={hideProcessKeyword}
            autoHideFullscreenWindows={autoHideFullscreenWindows}
            setAutoHideFullscreenWindows={setAutoHideFullscreenWindows}
          />
        );
      case 'position':
        return (
          <PositionSettingsPage islandPositionOffset={islandPositionOffset}
            islandPositionLocked={islandPositionLocked}
            onIslandPositionLockedChange={onIslandPositionLockedChange}
            applyIslandPositionOffset={applyIslandPositionOffset}
            islandPositionInput={islandPositionInput}
            setIslandPositionInput={setIslandPositionInput}
            applyIslandPositionInput={applyIslandPositionInput}
            islandPositionInputChanged={islandPositionInputChanged}
            cancelIslandPositionInput={cancelIslandPositionInput}
            islandDisplaySelection={islandDisplaySelection}
            islandDisplayOptions={islandDisplayOptions}
            setIslandDisplaySelection={setIslandDisplaySelection}
          />
        );
      case 'theme':
        return (
          <ThemeSettingsPage themeMode={themeMode}
            setThemeModeState={setThemeModeState}
            applyThemeMode={applyThemeMode}
            standaloneMacControls={standaloneMacControls}
            setStandaloneMacControls={setStandaloneMacControls}
            bgMediaType={bgMediaType}
            bgMediaPreviewUrl={bgMediaPreviewUrl}
            bgVideoFit={bgVideoFit}
            setBgVideoFit={setBgVideoFit}
            bgVideoMuted={bgVideoMuted}
            setBgVideoMuted={setBgVideoMuted}
            bgVideoLoop={bgVideoLoop}
            setBgVideoLoop={setBgVideoLoop}
            bgVideoVolume={bgVideoVolume}
            setBgVideoVolume={setBgVideoVolume}
            bgVideoRate={bgVideoRate}
            setBgVideoRate={setBgVideoRate}
            bgVideoHwDecode={bgVideoHwDecode}
            setBgVideoHwDecode={setBgVideoHwDecode}
            syncDesktopWallpaperOnBackgroundChange={syncDesktopWallpaperOnBackgroundChange}
            setSyncDesktopWallpaperOnBackgroundChange={setSyncDesktopWallpaperOnBackgroundChange}
            bgImageOpacity={bgImageOpacity}
            bgImageBlur={bgImageBlur}
            setBgImageOpacity={setBgImageOpacity}
            setBgImageBlur={setBgImageBlur}
            applyBgOpacity={applyBgOpacity}
            applyBgBlur={applyBgBlur}
            applyBgVideoFit={applyBgVideoFit}
            applyBgVideoMuted={applyBgVideoMuted}
            applyBgVideoLoop={applyBgVideoLoop}
            applyBgVideoVolume={applyBgVideoVolume}
            applyBgVideoRate={applyBgVideoRate}
            applyBgVideoHwDecode={applyBgVideoHwDecode}
            persistBgOpacity={persistBgOpacity}
            persistBgBlur={persistBgBlur}
            persistBgVideoFit={persistBgVideoFit}
            persistBgVideoMuted={persistBgVideoMuted}
            persistBgVideoLoop={persistBgVideoLoop}
            persistBgVideoVolume={persistBgVideoVolume}
            persistBgVideoRate={persistBgVideoRate}
            persistBgVideoHwDecode={persistBgVideoHwDecode}
            bgOpacitySaveTimerRef={bgOpacitySaveTimerRef}
            bgBlurSaveTimerRef={bgBlurSaveTimerRef}
            handleSelectBgImage={handleSelectBgImage}
            handleSelectBgVideo={handleSelectBgVideo}
            handleClearBgImage={handleClearBgImage}
            handleSelectBuiltinBgImage={handleSelectBuiltinBgImage}
            islandOpacity={islandOpacity}
            setIslandOpacity={setIslandOpacity}
            applyIslandOpacity={applyIslandOpacity}
            persistIslandOpacity={persistIslandOpacity}
            opacitySaveTimerRef={opacitySaveTimerRef}
            autoDimEnabled={autoDimEnabled}
            handleAutoDimEnabledChange={handleAutoDimEnabledChange}
            autoDimDelaySec={autoDimDelaySec}
            handleAutoDimDelayChange={handleAutoDimDelayChange}
            outlineMode={outlineMode}
            handleOutlineModeChange={handleOutlineModeChange}
          />
        );
      case 'behavior':
        return (
          <BehaviorSettingsPage expandLeaveIdle={expandLeaveIdle}
            setExpandLeaveIdle={setExpandLeaveIdle}
            maxExpandLeaveIdle={maxExpandLeaveIdle}
            setMaxExpandLeaveIdle={setMaxExpandLeaveIdle}
          />
        );
      case 'animation':
        return <AnimationSettingsPage />;
      case 'language':
        return <LanguageSettingsPage appLanguage={appLanguage} applyAppLanguage={applyAppLanguage} />;
      case 'url-parser':
        return (
          <UrlParserSettingsPage clipboardUrlMonitorEnabled={clipboardUrlMonitorEnabled}
            setClipboardUrlMonitorEnabled={setClipboardUrlMonitorEnabled}
            clipboardUrlDetectMode={clipboardUrlDetectMode}
            setClipboardUrlDetectMode={setClipboardUrlDetectMode}
            clipboardUrlBlacklist={clipboardUrlBlacklist}
            setClipboardUrlBlacklist={setClipboardUrlBlacklist}
            clipboardUrlSuppressInFavorites={clipboardUrlSuppressInFavorites}
            setClipboardUrlSuppressInFavorites={setClipboardUrlSuppressInFavorites}
          />
        );
      case 'clipboard-history':
        return <ClipboardHistorySettingsSection />;
      case 'alarm':
        return <AlarmSettingsPage />;
      case 'break-reminder':
        return <BreakReminderSettingsPage />;
      case 'autostart':
        return <AutostartSettingsPage autostartMode={autostartMode} setAutostartMode={setAutostartMode} />;
      case 'sound':
        return <SoundSettingsPage />;
      case 'notification':
        return <NotificationSettingsPage />;
      case 'performance':
        return <PerformanceSettingsPage />;
      case 'performance-monitor':
        return <PerformanceMonitorSettingsPage />;
      case 'screenshot-settings':
        return <ScreenshotSettingsPage />;
      default:
        return null;
    }
  };

  return (
    <div className="max-expand-settings-section">
      <div className="max-expand-settings-title settings-app-title-line">
        <span>{t('settings.labels.app', { defaultValue: '软件设置' })}</span>
        <span className="settings-app-title-sub">- {currentAppSettingsPageLabel}</span>
        <SettingsPageNavigationToggle expanded={pageNavigationExpanded}
          label={t(pageNavigationExpanded ? 'settings.navigation.collapse' : 'settings.navigation.expand')}
          onToggle={() => setPageNavigationExpanded((current) => !current)}
        />
      </div>

      <div className="settings-app-pages-layout">
        <div className="settings-app-page-main">{renderCurrentPage()}</div>
        <AppSettingsPageDots appSettingsPage={appSettingsPage}
          expanded={pageNavigationExpanded}
          appSettingsPages={appSettingsPages}
          settingsTabLabels={settingsTabLabels}
          setAppSettingsPage={setAppSettingsPage}
        />
      </div>
    </div>
  );
}
