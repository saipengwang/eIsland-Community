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
 * @file modelProfiles.ts
 * @description 自定义模型配置档案工具：归一化、创建、切换与局部更新。
 * @author 鸡哥
 */

import type { AiConfig, AiModelProfile } from '../types';

/**
 * 归一化模型配置列表，过滤非法项并裁剪字段。
 * @param raw - 任意来源的原始列表。
 * @returns 合法的模型配置列表。
 */
export function normalizeModelProfiles(raw: unknown): AiModelProfile[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const result: AiModelProfile[] = [];
  raw.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const source = item as Record<string, unknown>;
    const id = typeof source.id === 'string' ? source.id.trim() : '';
    const name = typeof source.name === 'string' ? source.name.trim() : '';
    if (!id || !name || seen.has(id)) return;
    seen.add(id);
    result.push({
      id,
      name,
      apiKey: typeof source.apiKey === 'string' ? source.apiKey.trim() : '',
      endpoint: typeof source.endpoint === 'string' ? source.endpoint.trim() : '',
      model: typeof source.model === 'string' ? source.model.trim() : '',
    });
  });
  return result;
}

/**
 * 创建一条新的模型配置档案。
 * @param patch - 可选的初始字段覆盖。
 * @returns 带唯一 ID 的模型配置。
 */
export function createModelProfile(patch: Partial<Omit<AiModelProfile, 'id'>> = {}): AiModelProfile {
  return {
    id: `profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: patch.name?.trim() || '未命名配置',
    apiKey: patch.apiKey?.trim() || '',
    endpoint: patch.endpoint?.trim() || '',
    model: patch.model?.trim() || '',
  };
}

/**
 * 计算切换到指定模型配置时需要写入 aiConfig 的字段。
 * @param profile - 目标模型配置。
 * @returns 含激活 ID、凭据同步与模型通道切换的局部配置。
 */
export function selectModelProfile(profile: AiModelProfile): Partial<AiConfig> {
  return {
    activeModelProfileId: profile.id,
    apiKey: profile.apiKey,
    endpoint: profile.endpoint,
    customApiModel: profile.model,
    model: 'custom-api',
  };
}

/**
 * 更新列表中的单条模型配置。
 * @param profiles - 当前模型配置列表。
 * @param id - 目标配置 ID。
 * @param patch - 需要覆盖的字段。
 * @returns 更新后的新列表（目标不存在时原样返回）。
 */
export function patchModelProfile(
  profiles: AiModelProfile[],
  id: string,
  patch: Partial<Omit<AiModelProfile, 'id'>>,
): AiModelProfile[] {
  let changed = false;
  const next = profiles.map((profile) => {
    if (profile.id !== id) return profile;
    changed = true;
    return {
      ...profile,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
      ...(patch.endpoint !== undefined ? { endpoint: patch.endpoint } : {}),
      ...(patch.model !== undefined ? { model: patch.model } : {}),
    };
  });
  return changed ? next : profiles;
}
