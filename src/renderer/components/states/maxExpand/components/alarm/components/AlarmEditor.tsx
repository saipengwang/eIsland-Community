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
 * @file AlarmEditor.tsx
 * @description 闹钟编辑面板组件（新建 / 编辑共用）。
 * @author 鸡哥
 */

import { useTranslation } from 'react-i18next';
import { previewAlarmSound, SYSTEM_ALARM_RINGTONE_OPTIONS } from '../../../../../../utils/audio/alarmSound';
import { ALL_WEEKDAYS } from '../types/alarmTypes';
import { toggleWeekday } from '../utils/alarmUtils';
import WheelPicker from './wheelPicker';
import type { AlarmEditorProps } from '../types/alarmEditorTypes';
import type { ReactElement } from 'react';

/**
 * 闹钟编辑面板（新建 / 编辑共用），提供时间滚轮选择、备注、重复日、铃声与循环播放设置
 * @param root0 - 整体入参（闹钟编辑状态与回调集合）
 * @param root0.adding - 是否为新建闹钟模式（false 表示编辑已有闹钟）
 * @param root0.visible - 面板是否可见
 * @param root0.hour - 闹钟小时（0-23）
 * @param root0.minute - 闹钟分钟（0-59）
 * @param root0.second - 闹钟秒（0-59）
 * @param root0.label - 闹钟备注文本
 * @param root0.repeat - 重复的星期列表
 * @param root0.ringtone - 选中的铃声标识
 * @param root0.loop - 是否循环播放铃声
 * @param root0.previewPlaying - 铃声试听是否正在播放
 * @param root0.repeatSummary - 生成重复规则摘要文本的函数
 * @param root0.weekdayLabel - 生成单个星期显示名的函数
 * @param root0.setHour - 更新小时的回调
 * @param root0.setMinute - 更新分钟的回调
 * @param root0.setSecond - 更新秒的回调
 * @param root0.setLabel - 更新备注文本的回调
 * @param root0.setRepeat - 更新重复星期列表的回调
 * @param root0.setRingtone - 更新铃声选择的回调
 * @param root0.setLoop - 更新循环播放开关的回调
 * @param root0.onCancel - 取消编辑的回调
 * @param root0.onSave - 保存闹钟的回调
 * @returns 闹钟编辑面板 React 元素
 */
export default function AlarmEditor({
  adding,
  visible,
  hour, minute, second,
  label, repeat, ringtone, loop,
  previewPlaying,
  repeatSummary, weekdayLabel,
  setHour, setMinute, setSecond,
  setLabel, setRepeat, setRingtone, setLoop,
  onCancel, onSave,
}: AlarmEditorProps): ReactElement {
  const { t } = useTranslation();

  return (
    <div className={`alarm-editor-panel${visible ? ' alarm-editor-panel--visible' : ''}`}>
      {/* 固定顶栏：标题 + 操作按钮 */}
      <div className="alarm-editor-panel-header">
        <div className="alarm-editor-panel-title">
          {adding
            ? t('maxExpand.alarm.newTitle', { defaultValue: '新建闹钟' })
            : t('maxExpand.alarm.editTitle', { defaultValue: '编辑闹钟' })}
        </div>
        <div className="alarm-editor-actions">
          <button className="alarm-editor-cancel-btn" type="button" onClick={onCancel}>
            {t('maxExpand.alarm.cancel', { defaultValue: '取消' })}
          </button>
          <button className="alarm-editor-save-btn" type="button" onClick={onSave}>
            {t('maxExpand.alarm.save', { defaultValue: '保存' })}
          </button>
        </div>
      </div>

      {/* 可滚动表单区域 */}
      <div className="alarm-editor-panel-body">
        <div className="alarm-editor-time-row">
          <WheelPicker min={0} max={23} value={hour} onChange={setHour} />
          <span className="alarm-editor-time-sep">:</span>
          <WheelPicker min={0} max={59} value={minute} onChange={setMinute} />
          <span className="alarm-editor-time-sep">:</span>
          <WheelPicker min={0} max={59} value={second} onChange={setSecond} />
        </div>

        <div className="alarm-editor-field">
          <div className="alarm-editor-field-label">{t('maxExpand.alarm.labelField', { defaultValue: '备注' })}</div>
          <input className="alarm-editor-label-input"
            type="text"
            placeholder={t('maxExpand.alarm.labelPlaceholder', { defaultValue: '闹钟备注（可选）' })}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>

        <div className="alarm-editor-field">
          <div className="alarm-editor-field-label-row">
            <span className="alarm-editor-field-label">{t('maxExpand.alarm.repeatField', { defaultValue: '重复' })}</span>
            <span className="alarm-editor-repeat-hint">{repeatSummary(repeat)}</span>
          </div>
          <div className="alarm-editor-weekdays">
            {ALL_WEEKDAYS.map((d) => (
              <button key={d}
                className={`alarm-weekday-btn${repeat.includes(d) ? ' alarm-weekday-btn--active' : ''}`}
                type="button"
                onClick={() => setRepeat(toggleWeekday(repeat, d))}
              >
                {weekdayLabel(d)}
              </button>
            ))}
          </div>
        </div>

        <div className="alarm-editor-field">
          <div className="alarm-editor-field-label-row">
            <span className="alarm-editor-field-label">{t('maxExpand.alarm.ringtoneField', { defaultValue: '铃声' })}</span>
            <button className="alarm-editor-preview-btn"
              type="button"
              onClick={() => previewAlarmSound(ringtone)}
            >
              {previewPlaying
                ? t('maxExpand.alarm.pausePreviewRingtone', { defaultValue: '暂停' })
                : t('maxExpand.alarm.previewRingtone', { defaultValue: '试听' })}
            </button>
          </div>
          <div className="alarm-editor-ringtone-options">
            {SYSTEM_ALARM_RINGTONE_OPTIONS.map((item) => (
              <button key={item.value}
                type="button"
                className={`alarm-editor-ringtone-btn${ringtone === item.value ? ' alarm-editor-ringtone-btn--active' : ''}`}
                onClick={() => setRingtone(item.value)}
              >
                {t(item.labelKey, { defaultValue: item.defaultLabel })}
              </button>
            ))}
          </div>
        </div>

        <div className="alarm-editor-field">
          <label className="alarm-editor-check-row">
            <input type="checkbox"
              checked={loop}
              onChange={(e) => setLoop(e.target.checked)}
            />
            {t('maxExpand.alarm.loopPlayback', { defaultValue: '循环播放铃声' })}
          </label>
        </div>
      </div>
    </div>
  );
}
