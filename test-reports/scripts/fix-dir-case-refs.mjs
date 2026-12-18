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
 * @file fix-dir-case-refs.mjs
 * @description 补救 rename-pascal-filenames 漏改的中间路径段引用（只替换路径上下文中的目录段，不碰标识符）
 * @author 鸡哥
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'coverage', '.git', 'target', 'test-reports', '.codegraph', '.temp', '.cache']);
const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md']);
const NAMES = ['AgentUsageTab', 'OverviewTab', 'PerformanceMonitorTab', 'SongTab', 'ToolsTab', 'TranslationTab', 'MaxExpandAppControls'];

const walk = (dir, files) => {
  readdirSync(dir).forEach((entry) => {
    if (SKIP_DIRS.has(entry)) return;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full, files);
    } else if (TEXT_EXT.has(entry.slice(entry.lastIndexOf('.')))) {
      files.push(full);
    }
  });
  return files;
};

const lowerMap = new Map(NAMES.map((name) => [name, name.charAt(0).toLowerCase() + name.slice(1)]));
// 路径上下文：前为 / 或 \，后为 / 或 \ 或引号。标识符不会满足该形态。
const patterns = NAMES.map((name) => ({
  re: new RegExp('(?<=[/\\\\])' + name + '(?=[/\\\\"\'`])', 'gu'),
  to: lowerMap.get(name),
}));

const files = walk(ROOT, []);
let touched = 0;
let hits = 0;
files.forEach((file) => {
  const text = readFileSync(file, 'utf8');
  let next = text;
  patterns.forEach(({ re, to }) => {
    re.lastIndex = 0;
    next = next.replace(re, () => {
      hits += 1;
      return to;
    });
  });
  if (next !== text) {
    writeFileSync(file, next);
    touched += 1;
  }
});
console.log(`扫描 ${files.length} 文件，改写 ${touched} 文件，命中 ${hits} 段`);
