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
 * @file AiSettingsSection.tsx
 * @description 设置页面 - AI 配置区块
 * @author 鸡哥
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingsPageNavigationToggle } from '../settingsPageNavigation';
import { createModelProfile, selectModelProfile, patchModelProfile } from '../../../../../../../store/utils/modelProfiles';
import { downloadLocalSttModel, getLocalSttModelStatus } from '../../../../../../../api/ai/localRealtimeStt';
import { LiquidOrbCanvas } from '../../../../../../components/DynamicIslandAgentInputBall';
import { LIQUID_ORB_UNIFORM_SEED } from '../../../../../../components/DynamicIslandAgentInputBall/config/uniformDefaults';
import { applyOrbColorsToUniforms } from '../../../../../../components/DynamicIslandAgentInputBall/utils/color';
import { SvgIcon } from '../../../../../../../utils/SvgIcon';
import { getOllamaModels, detectOllamaBaseUrl } from '../../../../../../../api/ai/ollamaLocalAgent';
import { AiSettingsPageDots } from './aiSettingsPageDots';
import type { SttEngine } from '../../../../../../../api/ai/types/realtimeSttEngine';
import type { AiModelProfile } from '../../../../../../../store/types';
import type { AiSettingsPageKey } from '../../utils/settingsConfig';

interface AiSettingsSectionProps {
  currentAiSettingsPageLabel: string;
  aiSettingsPage: AiSettingsPageKey;
  aiConfig: {
    apiKey: string;
    endpoint: string;
    model: string;
    customApiModel: string;
    modelProfiles: AiModelProfile[];
    activeModelProfileId: string;
    workspaces: string[];
    r1pxcAvatar: string;
    ollamaModel: string;
    ollamaBaseUrl: string;
    sttOrbEnabled: boolean;
    sttEngine: SttEngine;
    sttTencentAppId: string;
    sttTencentSecretId: string;
    sttTencentSecretKey: string;
    orbColorA: string;
    orbColorB: string;
  };
  setAiConfig: (config: Partial<AiSettingsSectionProps['aiConfig']>) => void;
  onAddWorkspace: () => void;
  onRemoveWorkspace: (index: number) => void;
  SettingsFieldComponent: (props: {
    label: string;
    value: string;
    placeholder?: string;
    type?: string;
    onChange: (v: string) => void;
  }) => ReactElement;
  aiSettingsPages: AiSettingsPageKey[];
  aiSettingsPageLabels: Record<string, string>;
  setAiSettingsPage: (page: AiSettingsPageKey) => void;
  isProUser: boolean;
}

/**
 * 渲染 AI 设置区块，含模型配置、工作区、头像、语音 Orb 样式等设置页
 * @param props - AI 配置和交互参数
 * @param props.currentAiSettingsPageLabel - 当前 AI 设置子页的显示名称
 * @param props.aiSettingsPage - 当前 AI 设置子页标识
 * @param props.aiConfig - AI 配置对象（密钥、端点、模型、工作区、Orb 颜色等）
 * @param props.setAiConfig - 局部更新 AI 配置的回调
 * @param props.onAddWorkspace - 新增工作区目录的回调
 * @param props.onRemoveWorkspace - 按索引移除工作区目录的回调
 * @param props.SettingsFieldComponent - 通用设置输入行组件
 * @param props.aiSettingsPages - AI 设置子页标识列表
 * @param props.aiSettingsPageLabels - 子页标识到显示名的映射
 * @param props.setAiSettingsPage - 切换 AI 设置子页的回调
 * @param props.isProUser - 是否为 Pro 用户
 * @returns AI 设置区域
 */
export default function AiSettingsSection({
  currentAiSettingsPageLabel,
  aiSettingsPage,
  aiConfig,
  setAiConfig,
  onAddWorkspace,
  onRemoveWorkspace,
  SettingsFieldComponent,
  aiSettingsPages,
  aiSettingsPageLabels,
  setAiSettingsPage,
  isProUser,
}: AiSettingsSectionProps): ReactElement {
  const { t } = useTranslation();
  const [pageNavigationExpanded, setPageNavigationExpanded] = useState(false);
  const SettingsField = SettingsFieldComponent;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [avatarUploadError, setAvatarUploadError] = useState<string>('');
  const [orbPreviewReady, setOrbPreviewReady] = useState(false);

  // ── 本地语音模型状态（stt 设置页） ──
  const [sttModel, setSttModel] = useState<{ phase: 'missing' | 'downloading' | 'ready' | 'error'; progress: number; message: string }>({
    phase: 'missing',
    progress: 0,
    message: '',
  });
  // 协议链路诊断：/ping 小响应用来区分“协议整体不通”与“大模型响应失败”
  const [sttPing, setSttPing] = useState<{ ok: boolean; detail: string } | null>(null);

  /** 触发本地语音模型下载；进度经原生事件推送更新。 */
  const handleDownloadSttModel = async (): Promise<void> => {
    setSttModel((current) => ({ ...current, phase: 'downloading', progress: 0, message: '' }));
    try {
      await downloadLocalSttModel();
    } catch (error) {
      setSttModel({
        phase: 'error',
        progress: 0,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  useEffect(() => {
    if (aiSettingsPage !== 'stt') return undefined;
    let active = true;
    // 链路探测：本地模型服务是否能把小响应送回渲染层
    const pingController = new AbortController();
    const pingTimer = setTimeout(() => pingController.abort(), 8000);
    void (async () => {
      try {
        const status = await getLocalSttModelStatus();
        if (active) {
          setSttModel(status);
        }
      } catch {
        // 状态查询失败时保持默认展示，等待事件推送更新
      }
      try {
        const { ping } = await window.api.sttModelArchiveUrl();
        const response = await fetch(ping, { signal: pingController.signal });
        const body = await response.text();
        if (active) {
          setSttPing({ ok: response.status === 200 && body === 'pong', detail: `HTTP ${response.status}` });
        }
      } catch (error) {
        if (active) {
          setSttPing({ ok: false, detail: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        clearTimeout(pingTimer);
      }
    })();
    const unsubscribe = window.api.onSttModelEvent((event) => {
      setSttModel({ phase: event.phase, progress: event.progress, message: event.message });
    });
    return () => {
      active = false;
      unsubscribe();
      pingController.abort();
      clearTimeout(pingTimer);
    };
  }, [aiSettingsPage]);

  const orbUniformOverrides = useMemo(
    () => applyOrbColorsToUniforms(LIQUID_ORB_UNIFORM_SEED, aiConfig.orbColorA, aiConfig.orbColorB),
    [aiConfig.orbColorA, aiConfig.orbColorB],
  );

  // ── Ollama 设置页状态 ──
  const [ollamaModelsList, setOllamaModelsList] = useState<string[]>([]);
  const [ollamaFetching, setOllamaFetching] = useState<boolean>(false);
  const [ollamaDetecting, setOllamaDetecting] = useState<boolean>(false);
  const [ollamaModelsHint, setOllamaModelsHint] = useState<string>('');
  const [ollamaDetectHint, setOllamaDetectHint] = useState<string>('');
  const [agentModelsList, setAgentModelsList] = useState<string[]>([]);
  const [agentModelsFetching, setAgentModelsFetching] = useState<boolean>(false);
  const [agentModelsHint, setAgentModelsHint] = useState<string>('');

  const resolveAgentModelsUrl = (rawEndpoint: string): string => {
    const endpoint = rawEndpoint.trim().replace(/\/+$/, '');
    if (!endpoint) {
      return '';
    }
    if (endpoint.endsWith('/v1/models') || endpoint.endsWith('/models')) {
      return endpoint;
    }
    if (endpoint.endsWith('/v1/chat/completions')) {
      return endpoint.replace(/\/v1\/chat\/completions$/, '/v1/models');
    }
    if (endpoint.endsWith('/chat/completions')) {
      return endpoint.replace(/\/chat\/completions$/, '/models');
    }
    if (endpoint.endsWith('/v1')) {
      return `${endpoint}/models`;
    }
    return `${endpoint}/v1/models`;
  };

  const handleFetchAgentModels = async (): Promise<void> => {
    const endpoint = aiConfig.endpoint?.trim() || '';
    if (!endpoint) {
      setAgentModelsList([]);
      setAgentModelsHint(t('settings.ai.agentModelFetchNeedEndpoint', { defaultValue: '请先填写 API Endpoint' }));
      return;
    }
    const modelsUrl = resolveAgentModelsUrl(endpoint);
    setAgentModelsFetching(true);
    setAgentModelsHint('');
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      const apiKey = aiConfig.apiKey?.trim() || '';
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      const response = await fetch(modelsUrl, { headers, method: 'GET' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = await response.json() as {
        data?: Array<{ id?: unknown }>;
      };
      const list = Array.isArray(payload?.data)
        ? payload.data
          .map((item) => (typeof item?.id === 'string' ? item.id.trim() : ''))
          .filter((item) => item.length > 0)
        : [];
      setAgentModelsList(list);
      setAgentModelsHint(
        list.length > 0
          ? t('settings.ai.agentModelFetchOk', { defaultValue: '已获取 {{count}} 个模型', count: list.length })
          : t('settings.ai.agentModelFetchEmpty', { defaultValue: '未获取到模型，请检查接口是否支持 /models' }),
      );
    } catch {
      setAgentModelsList([]);
      setAgentModelsHint(t('settings.ai.agentModelFetchFail', { defaultValue: '获取模型列表失败，请检查 Endpoint / Key' }));
    } finally {
      setAgentModelsFetching(false);
    }
  };

  const handleFetchOllamaModels = async (): Promise<void> => {
    setOllamaFetching(true);
    setOllamaModelsHint('');
    try {
      const baseUrl = aiConfig.ollamaBaseUrl?.trim() || undefined;
      const list = await getOllamaModels(baseUrl);
      setOllamaModelsList(list);
      if (list.length === 0) {
        setOllamaModelsHint(t('settings.ai.ollamaFetchEmpty', { defaultValue: '未检测到本地 Ollama 模型' }));
      } else {
        setOllamaModelsHint(t('settings.ai.ollamaFetchOk', {
          defaultValue: '已找到 {{count}} 个本地模型',
          count: list.length,
        }));
      }
    } catch {
      setOllamaModelsList([]);
      setOllamaModelsHint(t('settings.ai.ollamaFetchFail', { defaultValue: '获取模型列表失败，请检查 Ollama 服务' }));
    } finally {
      setOllamaFetching(false);
    }
  };

  const handleDetectOllamaPort = async (): Promise<void> => {
    setOllamaDetecting(true);
    setOllamaDetectHint('');
    try {
      const detected = await detectOllamaBaseUrl();
      if (detected) {
        setAiConfig({ ollamaBaseUrl: detected });
        setOllamaDetectHint(t('settings.ai.ollamaDetectOk', {
          defaultValue: '已检测到 {{url}}',
          url: detected,
        }));
      } else {
        setOllamaDetectHint(t('settings.ai.ollamaDetectFail', {
          defaultValue: '未检测到运行中的 Ollama 服务，请确认已启动 ollama serve',
        }));
      }
    } finally {
      setOllamaDetecting(false);
    }
  };

  // ── 模型配置档案：编辑当前字段时同步写回激活的配置 ──
  const updateActiveProfile = (patch: Partial<Omit<AiModelProfile, 'id'>>): void => {
    const configPatch: Partial<AiSettingsSectionProps['aiConfig']> = {};
    if (patch.apiKey !== undefined) configPatch.apiKey = patch.apiKey;
    if (patch.endpoint !== undefined) configPatch.endpoint = patch.endpoint;
    if (patch.model !== undefined) configPatch.customApiModel = patch.model;
    if (aiConfig.activeModelProfileId) {
      configPatch.modelProfiles = patchModelProfile(aiConfig.modelProfiles, aiConfig.activeModelProfileId, patch);
    }
    setAiConfig(configPatch);
  };

  /** 新增配置：以当前输入框凭据作为初始值，避免未保存内容丢失 */
  const handleAddModelProfile = (): void => {
    const profile = createModelProfile({
      name: t('settings.ai.modelProfileNewName', {
        defaultValue: '模型配置 {{index}}',
        index: aiConfig.modelProfiles.length + 1,
      }),
      apiKey: aiConfig.apiKey,
      endpoint: aiConfig.endpoint,
      model: aiConfig.customApiModel,
    });
    setAiConfig({
      modelProfiles: [...aiConfig.modelProfiles, profile],
      ...selectModelProfile(profile),
    });
  };

  /** 删除当前配置：激活剩余第一条；正在使用自定义通道时同步其凭据 */
  const handleRemoveModelProfile = (): void => {
    const id = aiConfig.activeModelProfileId;
    if (!id) {
      return;
    }
    const rest = aiConfig.modelProfiles.filter((profile) => profile.id !== id);
    const nextActive = rest[0];
    setAiConfig({
      modelProfiles: rest,
      activeModelProfileId: nextActive?.id ?? '',
      ...(nextActive && aiConfig.model === 'custom-api' ? {
        apiKey: nextActive.apiKey,
        endpoint: nextActive.endpoint,
        customApiModel: nextActive.model,
      } : {}),
    });
  };

  const readAvatarFile = (file: File): void => {
    if (!file.type.startsWith('image/')) {
      setAvatarUploadError(t('settings.ai.r1pxcAvatarFileTypeError', { defaultValue: '请选择图片文件（png/jpg/webp 等）' }));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result.startsWith('data:image/')) {
        setAvatarUploadError(t('settings.ai.r1pxcAvatarReadError', { defaultValue: '头像读取失败，请换一张图片重试' }));
        return;
      }
      setAvatarUploadError('');
      setAiConfig({ r1pxcAvatar: result });
    };
    reader.onerror = () => {
      setAvatarUploadError(t('settings.ai.r1pxcAvatarReadError', { defaultValue: '头像读取失败，请换一张图片重试' }));
    };
    reader.readAsDataURL(file);
  };

  // ── JSX 事件处理：统一提取为具名处理函数（react/jsx-no-bind） ──
  const handleProfileSelectChange = (event: React.ChangeEvent<HTMLSelectElement>): void => {
    const nextId = event.target.value;
    if (!nextId) {
      setAiConfig({ activeModelProfileId: '' });
      return;
    }
    const target = aiConfig.modelProfiles.find((profile) => profile.id === nextId);
    if (target) {
      setAiConfig(selectModelProfile(target));
    }
  };
  const handleProfileNameChange = (v: string): void => {
    updateActiveProfile({ name: v });
  };
  const handleApiKeyChange = (v: string): void => {
    updateActiveProfile({ apiKey: v });
  };
  const handleEndpointChange = (v: string): void => {
    updateActiveProfile({ endpoint: v });
  };
  const handleAgentModelChange = (v: string): void => {
    updateActiveProfile({ model: v });
  };
  const handleAgentModelSelectChange = (event: React.ChangeEvent<HTMLSelectElement>): void => {
    const nextModel = event.target.value;
    if (nextModel) {
      updateActiveProfile({ model: nextModel });
    }
  };
  const makeWorkspaceRemoveHandler = (index: number) => (): void => {
    onRemoveWorkspace(index);
  };
  const handleAvatarFileChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file) {
      readAvatarFile(file);
    }
    event.currentTarget.value = '';
  };
  const handleAvatarDropzoneClick = (): void => {
    fileInputRef.current?.click();
  };
  const handleAvatarDropzoneKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      fileInputRef.current?.click();
    }
  };
  const handleAvatarDropzoneDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
  };
  const handleAvatarDropzoneDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const file = event.dataTransfer.files?.[0];
    if (file) {
      readAvatarFile(file);
    }
  };
  const handleOllamaModelChange = (v: string): void => {
    setAiConfig({ ollamaModel: v });
  };
  const makeOllamaModelChipHandler = (model: string) => (): void => {
    setAiConfig({ ollamaModel: model });
  };
  const handleOllamaBaseUrlChange = (v: string): void => {
    setAiConfig({ ollamaBaseUrl: v });
  };
  const makeSttEngineChangeHandler = (engine: SttEngine) => (): void => {
    setAiConfig({ sttEngine: engine });
  };
  const handleSttTencentAppIdChange = (v: string): void => {
    setAiConfig({ sttTencentAppId: v });
  };
  const handleSttTencentSecretIdChange = (v: string): void => {
    setAiConfig({ sttTencentSecretId: v });
  };
  const handleSttTencentSecretKeyChange = (v: string): void => {
    setAiConfig({ sttTencentSecretKey: v });
  };
  const handleSttOrbToggleChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    setAiConfig({ sttOrbEnabled: event.target.checked });
  };
  const handleOrbColorAChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    setAiConfig({ orbColorA: event.target.value });
  };
  const handleOrbColorAReset = (): void => {
    setAiConfig({ orbColorA: '' });
  };
  const handleOrbColorBChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    setAiConfig({ orbColorB: event.target.value });
  };
  const handleOrbColorBReset = (): void => {
    setAiConfig({ orbColorB: '' });
  };
  const handleOrbPreviewReady = (): void => {
    setOrbPreviewReady(true);
  };
  const handleOrbPreviewError = (): void => {
    setOrbPreviewReady(true);
  };
  const handlePageNavigationToggle = (): void => {
    setPageNavigationExpanded((current) => !current);
  };

  const renderGeneralPage = (): ReactElement => (
    <div className="settings-cards">
      {/* 卡片 1:模型凭据 */}
      <div className="settings-card" style={isProUser ? undefined : { opacity: 0.5, pointerEvents: 'none' }} aria-disabled={!isProUser}>
        <div className="settings-card-header">
          <div className="settings-card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <img src={SvgIcon.PRO} alt="PRO" width={16} height={16} style={{ flexShrink: 0 }} />
            {t('settings.ai.credentialsTitle', { defaultValue: '模型凭据' })}
          </div>
          <div className="settings-card-subtitle">{t('settings.ai.credentialsHint', { defaultValue: '用于 Agent 中转调用的自定义 API 凭据（可选）' })}</div>
        </div>
        <div className="settings-field-group">
          {/* 模型配置管理：多套凭据保存与切换 */}
          <div className="settings-field">
            <label className="settings-field-label">
              {t('settings.ai.modelProfileLabel', { defaultValue: '模型配置' })}
            </label>
            <select className="settings-field-input settings-ai-model-profile-select"
              value={aiConfig.activeModelProfileId}
              onChange={handleProfileSelectChange}
            >
              <option value="">{t('settings.ai.modelProfileUnsaved', { defaultValue: '未保存（手动输入）' })}</option>
              {aiConfig.modelProfiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="settings-ai-workspace-add-btn"
              type="button"
              style={{ marginTop: -4, flex: 1 }}
              onClick={handleAddModelProfile}
            >
              {t('settings.ai.modelProfileAdd', { defaultValue: '新增配置' })}
            </button>
            <button className="settings-ai-workspace-add-btn"
              type="button"
              style={{ marginTop: -4, flex: 1 }}
              disabled={!aiConfig.activeModelProfileId}
              onClick={handleRemoveModelProfile}
            >
              {t('settings.ai.modelProfileDelete', { defaultValue: '删除配置' })}
            </button>
          </div>
          {aiConfig.activeModelProfileId && (
            <SettingsField label={t('settings.ai.modelProfileName', { defaultValue: '配置名称' })}
              value={aiConfig.modelProfiles.find((profile) => profile.id === aiConfig.activeModelProfileId)?.name ?? ''}
              placeholder={t('settings.ai.modelProfileNewName', {
                defaultValue: '模型配置 {{index}}',
                index: aiConfig.modelProfiles.length,
              })}
              onChange={handleProfileNameChange}
            />
          )}
          <SettingsField label={t('settings.ai.apiKey', { defaultValue: 'API Key' })}
            value={aiConfig.apiKey}
            placeholder="sk-..."
            type="password"
            onChange={handleApiKeyChange}
          />
          <SettingsField label={t('settings.ai.apiEndpoint', { defaultValue: 'API Endpoint' })}
            value={aiConfig.endpoint}
            placeholder="https://api.openai.com/v1"
            onChange={handleEndpointChange}
          />
          <SettingsField label={t('settings.ai.agentModel', { defaultValue: 'Agent 模型' })}
            value={aiConfig.customApiModel}
            placeholder="gpt-4o-mini"
            onChange={handleAgentModelChange}
          />
          <button className="settings-ai-workspace-add-btn"
            type="button"
            disabled={agentModelsFetching}
            onClick={handleFetchAgentModels}
            style={{ marginTop: -4 }}
          >
            {agentModelsFetching
              ? t('settings.ai.agentModelFetching', { defaultValue: '正在获取…' })
              : t('settings.ai.agentModelFetchBtn', { defaultValue: '获取可用模型' })}
          </button>
          {agentModelsHint && (
            <div style={{ fontSize: 11, color: 'rgba(var(--color-text-rgb), 0.5)', marginTop: -2 }}>
              {agentModelsHint}
            </div>
          )}
          {agentModelsList.length > 0 && (
            <div className="settings-field" style={{ marginTop: 2 }}>
              <label className="settings-field-label">
                {t('settings.ai.agentModelDropdown', { defaultValue: '模型下拉选择' })}
              </label>
              <select className="settings-field-input"
                value={agentModelsList.includes(aiConfig.customApiModel) ? aiConfig.customApiModel : ''}
                onChange={handleAgentModelSelectChange}
              >
                <option value="">{t('settings.ai.agentModelSelectPlaceholder', { defaultValue: '请选择模型' })}</option>
                {agentModelsList.map((modelItem) => (
                  <option key={modelItem} value={modelItem}>
                    {modelItem}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* 卡片 2:工作区 */}
      <div className="settings-card">
        <div className="settings-card-header">
          <div className="settings-card-title">{t('settings.ai.workspaceTitle', { defaultValue: 'Agent 工作区' })}</div>
          <div className="settings-card-subtitle">{t('settings.ai.workspaceHint', { defaultValue: '配置 Agent 可操作的文件目录,所有文件读写、搜索、命令执行仅限于工作区内' })}</div>
        </div>
        <div className="settings-ai-workspace-area">
          {aiConfig.workspaces.length > 0 && (
            <ul className="settings-ai-workspace-list">
              {aiConfig.workspaces.map((ws, idx) => (
                <li key={ws} className="settings-ai-workspace-item">
                  <span className="settings-ai-workspace-path" title={ws}>{ws}</span>
                  <button className="settings-ai-workspace-remove-btn"
                    type="button"
                    onClick={makeWorkspaceRemoveHandler(idx)}
                    title={t('settings.ai.workspaceRemove', { defaultValue: '移除' })}
                    aria-label={t('settings.ai.workspaceRemove', { defaultValue: '移除' })}
                  >
                    <img src={SvgIcon.CANCEL} alt="" draggable={false} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {aiConfig.workspaces.length === 0 && (
            <div className="settings-ai-workspace-empty">
              {t('settings.ai.workspaceEmpty', { defaultValue: '未配置工作区，Agent 文件操作将被禁止' })}
            </div>
          )}
          <button className="settings-ai-workspace-add-btn"
            type="button"
            onClick={onAddWorkspace}
          >
            {t('settings.ai.workspaceAdd', { defaultValue: '+ 添加工作区文件夹' })}
          </button>
        </div>
      </div>
    </div>
  );

  const renderR1pxcPage = (): ReactElement => (
    <div className="settings-cards">
      {/* r1pxc Agent 头像配置 */}
      <div className="settings-card">
        <div className="settings-card-header">
          <div className="settings-card-title">{t('settings.ai.r1pxcConfigTitle', { defaultValue: 'r1pxc Agent 头像配置' })}</div>
          <div className="settings-card-subtitle">{t('settings.ai.r1pxcConfigHint', { defaultValue: '支持拖入图片或从文件资源管理器选择，不支持 URL' })}</div>
        </div>
        <div className="settings-field-group">
          <input ref={fileInputRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={handleAvatarFileChange}
          />
          <div className="settings-r1pxc-avatar-dropzone"
            role="button"
            tabIndex={0}
            onClick={handleAvatarDropzoneClick}
            onKeyDown={handleAvatarDropzoneKeyDown}
            onDragOver={handleAvatarDropzoneDragOver}
            onDrop={handleAvatarDropzoneDrop}
          >
            {aiConfig.r1pxcAvatar ? (
              <div className="settings-r1pxc-avatar-preview">
                <img className="settings-r1pxc-avatar-img"
                  src={aiConfig.r1pxcAvatar}
                  alt="r1pxc-avatar"
                />
                <span className="settings-r1pxc-avatar-hint">
                  {t('settings.ai.r1pxcAvatarReplace', { defaultValue: '点击或拖入图片以替换头像' })}
                </span>
              </div>
            ) : (
              <span className="settings-r1pxc-avatar-hint">
                {t('settings.ai.r1pxcAvatarUploadHint', { defaultValue: '拖入图片，或点击从文件资源管理器选择' })}
              </span>
            )}
          </div>
          {avatarUploadError && (
            <div className="settings-r1pxc-avatar-error">
              {avatarUploadError}
            </div>
          )}
          {aiConfig.r1pxcAvatar && (
            <button className="settings-r1pxc-avatar-clear-btn"
              type="button"
              onClick={() => {
                setAvatarUploadError('');
                setAiConfig({ r1pxcAvatar: '' });
              }}
            >
              {t('settings.ai.r1pxcAvatarClear', { defaultValue: '清除头像' })}
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const renderOllamaPage = (): ReactElement => (
    <div className="settings-cards">
      <div className="settings-card" style={isProUser ? undefined : { opacity: 0.5, pointerEvents: 'none' }} aria-disabled={!isProUser}>
        <div className="settings-card-header">
          <div className="settings-card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <img src={SvgIcon.PRO} alt="PRO" width={16} height={16} style={{ flexShrink: 0 }} />
            {t('settings.ai.ollamaTitle', { defaultValue: 'Ollama 本地模型' })}
          </div>
          <div className="settings-card-subtitle">{t('settings.ai.ollamaHint', { defaultValue: '配置本地 Ollama 服务地址与默认模型，在模型下拉中选择 ollama 即可使用' })}</div>
        </div>
        <div className="settings-field-group">
          {/* 模型名称 + 获取按钮 */}
          <SettingsField label={t('settings.ai.ollamaModel', { defaultValue: '模型名称' })}
            value={aiConfig.ollamaModel}
            placeholder="qwen3:8b"
            onChange={handleOllamaModelChange}
          />
          <button className="settings-ai-workspace-add-btn"
            type="button"
            disabled={ollamaFetching}
            onClick={handleFetchOllamaModels}
            style={{ marginTop: -4 }}
          >
            {ollamaFetching
              ? t('settings.ai.ollamaFetching', { defaultValue: '正在获取…' })
              : t('settings.ai.ollamaFetchBtn', { defaultValue: '获取本地模型列表' })}
          </button>
          {ollamaModelsHint && (
            <div style={{ fontSize: 11, color: 'rgba(var(--color-text-rgb), 0.5)', marginTop: -2 }}>
              {ollamaModelsHint}
            </div>
          )}
          {ollamaModelsList.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
              {ollamaModelsList.map((m) => (
                <button key={m}
                  type="button"
                  className={`settings-ollama-model-chip${aiConfig.ollamaModel === m ? ' active' : ''}`}
                  onClick={makeOllamaModelChipHandler(m)}
                  title={m}
                >
                  {m}
                </button>
              ))}
            </div>
          )}

          {/* 服务地址 + 自动检测按钮 */}
          <SettingsField label={t('settings.ai.ollamaBaseUrl', { defaultValue: '服务地址' })}
            value={aiConfig.ollamaBaseUrl}
            placeholder="http://localhost:11434"
            onChange={handleOllamaBaseUrlChange}
          />
          <button className="settings-ai-workspace-add-btn"
            type="button"
            disabled={ollamaDetecting}
            onClick={handleDetectOllamaPort}
            style={{ marginTop: -4 }}
          >
            {ollamaDetecting
              ? t('settings.ai.ollamaDetecting', { defaultValue: '正在检测…' })
              : t('settings.ai.ollamaDetectBtn', { defaultValue: '自动检测 Ollama 端口' })}
          </button>
          {ollamaDetectHint && (
            <div style={{ fontSize: 11, color: 'rgba(var(--color-text-rgb), 0.5)', marginTop: -2 }}>
              {ollamaDetectHint}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  /** 本地模型下载按钮文案（按状态区分，避免嵌套三元） */
  const getSttDownloadLabel = (): string => {
    if (sttModel.phase === 'ready') {
      return t('settings.ai.sttLocalReady', { defaultValue: '模型已就绪' });
    }
    if (sttModel.phase === 'downloading') {
      return t('settings.ai.sttLocalDownloading', { defaultValue: '正在下载…' });
    }
    if (sttModel.phase === 'error') {
      return t('settings.ai.sttLocalRetry', { defaultValue: '重新下载' });
    }
    return t('settings.ai.sttLocalDownload', { defaultValue: '下载本地模型（约 40MB）' });
  };

  /**
   * 渲染语音识别设置页：引擎选择、腾讯云直连凭据与本地离线模型管理
   * @returns 语音识别设置页面 React 元素
   */
  const renderSttPage = (): ReactElement => {
    const engineOptions: Array<{ value: SttEngine; label: string; desc: string }> = [
      {
        value: 'local',
        label: t('settings.ai.sttEngineLocal', { defaultValue: '本地离线' }),
        desc: t('settings.ai.sttEngineLocalDesc', {
          defaultValue: '识别完全在本地完成，无需联网；首次使用需下载约 40MB 中文模型。',
        }),
      },
      {
        value: 'tencent-direct',
        label: t('settings.ai.sttEngineTencent', { defaultValue: '腾讯云直连' }),
        desc: t('settings.ai.sttEngineTencentDesc', {
          defaultValue: '使用自己的腾讯云密钥直连识别，按腾讯云官方计费；密钥仅保存在本机。',
        }),
      },
    ];
    const activeEngineDesc = engineOptions.find((option) => option.value === aiConfig.sttEngine)?.desc ?? '';

    return (
      <div className="settings-cards">
        <div className="settings-card">
          <div className="settings-card-header">
            <div className="settings-card-title">{t('settings.ai.sttEngineTitle', { defaultValue: '语音识别引擎' })}</div>
            <div className="settings-card-subtitle">{t('settings.ai.sttEngineHint', { defaultValue: '选择语音输入使用的识别方式' })}</div>
          </div>
          <div className="settings-field-group">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {engineOptions.map((option) => (
                <button key={option.value}
                  type="button"
                  className={`settings-ollama-model-chip${aiConfig.sttEngine === option.value ? ' active' : ''}`}
                  onClick={makeSttEngineChangeHandler(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {activeEngineDesc && (
              <div style={{ fontSize: 11, color: 'rgba(var(--color-text-rgb), 0.5)' }}>
                {activeEngineDesc}
              </div>
            )}
          </div>
        </div>

        {aiConfig.sttEngine === 'tencent-direct' && (
          <div className="settings-card">
            <div className="settings-card-header">
              <div className="settings-card-title">{t('settings.ai.sttTencentTitle', { defaultValue: '腾讯云语音识别凭据' })}</div>
              <div className="settings-card-subtitle">{t('settings.ai.sttTencentHint', { defaultValue: '在腾讯云控制台开通实时语音识别后，从 API 密钥管理页获取并填写以下信息' })}</div>
            </div>
            <div className="settings-field-group">
              <SettingsField label={t('settings.ai.sttTencentAppId', { defaultValue: 'APPID' })}
                value={aiConfig.sttTencentAppId}
                placeholder="1259xxxxxx"
                onChange={handleSttTencentAppIdChange}
              />
              <SettingsField label={t('settings.ai.sttTencentSecretId', { defaultValue: 'SecretId' })}
                value={aiConfig.sttTencentSecretId}
                placeholder="AKIDxxxxxxxx"
                onChange={handleSttTencentSecretIdChange}
              />
              <SettingsField label={t('settings.ai.sttTencentSecretKey', { defaultValue: 'SecretKey' })}
                type="password"
                value={aiConfig.sttTencentSecretKey}
                placeholder={t('settings.ai.sttTencentSecretKeyPlaceholder', { defaultValue: '仅保存在本机，用于本机直连签名' })}
                onChange={handleSttTencentSecretKeyChange}
              />
            </div>
          </div>
        )}

        {aiConfig.sttEngine === 'local' && (
          <div className="settings-card">
            <div className="settings-card-header">
              <div className="settings-card-title">{t('settings.ai.sttLocalTitle', { defaultValue: '本地离线模型' })}</div>
              <div className="settings-card-subtitle">{t('settings.ai.sttLocalHint', { defaultValue: '下载约 40MB 的中文离线模型，下载完成后语音识别完全在本地完成，无需联网' })}</div>
            </div>
            <div className="settings-field-group">
              <button className="settings-ai-workspace-add-btn"
                type="button"
                disabled={sttModel.phase === 'downloading' || sttModel.phase === 'ready'}
                onClick={handleDownloadSttModel}
              >
                {getSttDownloadLabel()}
              </button>
              {sttModel.phase === 'downloading' && (
                <div className="settings-stt-progress-track">
                  <div className="settings-stt-progress-fill" style={{ width: `${Math.min(100, Math.max(0, sttModel.progress))}%` }} />
                </div>
              )}
              {sttModel.phase === 'downloading' && (
                <div style={{ fontSize: 11, color: 'rgba(var(--color-text-rgb), 0.5)' }}>
                  {t('settings.ai.sttLocalProgress', { defaultValue: '下载进度 {{progress}}%', progress: sttModel.progress })}
                </div>
              )}
              {sttModel.phase === 'error' && sttModel.message && (
                <div style={{ fontSize: 11, color: '#e5484d' }}>
                  {sttModel.message}
                </div>
              )}
              {sttPing && (
                <div style={{ fontSize: 11, color: sttPing.ok ? 'rgba(var(--color-text-rgb), 0.5)' : '#e5484d' }}>
                  {sttPing.ok
                    ? t('settings.ai.sttPingOk', { defaultValue: '协议链路探测：正常（{{detail}}）', detail: sttPing.detail })
                    : t('settings.ai.sttPingFail', { defaultValue: '协议链路探测：失败（{{detail}}）', detail: sttPing.detail })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  /**
   * 渲染 Orb 样式设置页面，含 STT 界面 Orb 开关、Orb 双色自定义与实时预览
   * @returns Orb 样式设置页面 React 元素
   */
  const renderOrbStylePage = (): ReactElement => (
    <div className="settings-cards">
      {/* 卡片: STT 界面 Orb 开关 */}
      <div className="settings-card">
        <div className="settings-card-header">
          <div className="settings-card-title">{t('settings.ai.sttOrbTitle', { defaultValue: 'STT 界面 Orb' })}</div>
          <div className="settings-card-subtitle">{t('settings.ai.sttOrbHint', { defaultValue: '控制语音输入界面是否显示液态 Orb 动画，关闭后将使用简约指示点代替' })}</div>
        </div>
        <div className="settings-card-inline-row">
          <label className="settings-card-check">
            <input type="checkbox"
              checked={aiConfig.sttOrbEnabled}
              onChange={handleSttOrbToggleChange}
            />
            {t('settings.ai.sttOrbToggle', { defaultValue: '在 STT 界面启用 Agent Orb' })}
          </label>
        </div>
      </div>

      <div className="settings-orb-preview-row">
        <div className="settings-card settings-orb-preview-card">
          <div className="settings-card-header">
            <div className="settings-card-title">{t('settings.ai.orbColorTitle', { defaultValue: 'Orb 颜色自定义' })}</div>
            <div className="settings-card-subtitle">{t('settings.ai.orbColorHint', { defaultValue: '自定义液态 Orb 的主色调，留空则使用默认颜色' })}</div>
          </div>
          <div className="settings-field-group">
            <div className="settings-field">
              <label className="settings-field-label">{t('settings.ai.orbColorA', { defaultValue: '主色 A' })}</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input type="color"
                  value={aiConfig.orbColorA || '#d86bff'}
                  onChange={handleOrbColorAChange}
                />
                <input className="settings-field-input"
                  type="text"
                  value={aiConfig.orbColorA}
                  placeholder={t('settings.ai.orbColorPlaceholder', { defaultValue: '留空使用默认，如 #d86bff' })}
                  onChange={handleOrbColorAChange}
                />
                {aiConfig.orbColorA && (
                  <button className="settings-ai-workspace-remove-btn"
                    type="button"
                    onClick={handleOrbColorAReset}
                    title={t('settings.ai.orbColorReset', { defaultValue: '重置为默认' })}
                  >
                    <img src={SvgIcon.CANCEL} alt="" draggable={false} />
                  </button>
                )}
              </div>
            </div>
            <div className="settings-field">
              <label className="settings-field-label">{t('settings.ai.orbColorB', { defaultValue: '主色 B' })}</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input type="color"
                  value={aiConfig.orbColorB || '#f4ff69'}
                  onChange={handleOrbColorBChange}
                />
                <input className="settings-field-input"
                  type="text"
                  value={aiConfig.orbColorB}
                  placeholder={t('settings.ai.orbColorPlaceholder', { defaultValue: '留空使用默认，如 #f4ff69' })}
                  onChange={handleOrbColorBChange}
                />
                {aiConfig.orbColorB && (
                  <button className="settings-ai-workspace-remove-btn"
                    type="button"
                    onClick={handleOrbColorBReset}
                    title={t('settings.ai.orbColorReset', { defaultValue: '重置为默认' })}
                  >
                    <img src={SvgIcon.CANCEL} alt="" draggable={false} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
        <div className="settings-orb-preview-container">
          <div className="settings-orb-preview-stage">
            <LiquidOrbCanvas uniformOverrides={orbUniformOverrides}
              onReady={handleOrbPreviewReady}
              onError={handleOrbPreviewError}
            />
            {!orbPreviewReady && (
              <div className="settings-orb-preview-loading"
                role="status"
                aria-label={t('agent.liquidOrb.loadingLabel', { defaultValue: '正在加载液态玻璃球预览' })}
              >
                <span className="settings-orb-preview-spinner" />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  const renderCurrentPage = (): ReactElement | null => {
    switch (aiSettingsPage) {
      case 'general':
        return renderGeneralPage();
      case 'r1pxc':
        return renderR1pxcPage();
      case 'ollama':
        return renderOllamaPage();
      case 'stt':
        return renderSttPage();
      case 'orb-style':
        return renderOrbStylePage();
      default:
        return null;
    }
  };

  return (
    <div className="max-expand-settings-section">
      <div className="max-expand-settings-title settings-app-title-line">
        <span>{t('settings.labels.ai', { defaultValue: 'AI Agent' })}</span>
        <span className="settings-app-title-sub">- {currentAiSettingsPageLabel}</span>
        <SettingsPageNavigationToggle expanded={pageNavigationExpanded}
          label={t(pageNavigationExpanded ? 'settings.navigation.collapse' : 'settings.navigation.expand')}
          onToggle={handlePageNavigationToggle}
        />
      </div>
      <div className="settings-app-pages-layout">
        <div className="settings-app-page-main">{renderCurrentPage()}</div>
        <AiSettingsPageDots aiSettingsPage={aiSettingsPage}
          expanded={pageNavigationExpanded}
          aiSettingsPages={aiSettingsPages}
          settingsTabLabels={aiSettingsPageLabels}
          setAiSettingsPage={setAiSettingsPage}
        />
      </div>
    </div>
  );
}
