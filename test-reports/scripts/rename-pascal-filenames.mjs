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
 * @file rename-pascal-filenames.mjs
 * @description 按 §3.20.5 批量把 PascalCase 文件名改为 camelCase，并改写全仓字符串内路径引用
 * @author 鸡哥
 */

import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const LINT_JSON = join(ROOT, 'test-reports', 'logs', 'lint-after-fix2.json');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'coverage', '.git', 'target', 'test-reports', '.codegraph', '.temp', '.cache']);
const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md']);

/** 首段首字母小写（其余点分段已合规）：CustomFoo.test.ts → customFoo.test.ts */
const renameBase = (base) => {
  const parts = base.split('.');
  parts[0] = parts[0].charAt(0).toLowerCase() + parts[0].slice(1);
  return parts.join('.');
};

/** 正则特殊字符转义 */
const escapeRe = (text) => text.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const lint = JSON.parse(readFileSync(LINT_JSON, 'utf8'));
const targets = [];
lint.forEach((row) => {
  if (row.messages.some((message) => message.ruleId === 'project/filename')) targets.push(row.filePath);
});

console.log(`待重命名文件: ${targets.length}`);
const pairs = [];
const skipped = [];
targets.forEach((source) => {
  const dir = dirname(source);
  const oldName = basename(source);
  const newName = renameBase(oldName);
  if (newName === oldName) return;
  const target = join(dir, newName);
  // Windows 大小写不敏感：existsSync 对仅大小写不同的自身也会命中，需排除。
  if (target.toLowerCase() !== source.toLowerCase() && readdirSync(dir).some((entry) => entry.toLowerCase() === newName.toLowerCase())) {
    skipped.push(`${source} → ${newName}（目标已存在）`);
    return;
  }
  pairs.push({ source, target, oldName, newName });
});

// 两步重命名规避大小写不敏感文件系统的大小写修改限制。
pairs.forEach(({ source, target, newName }) => {
  const tmp = join(dirname(source), `.__rename_tmp__${newName}`);
  renameSync(source, tmp);
  renameSync(tmp, target);
});
console.log(`重命名完成: ${pairs.length}，跳过: ${skipped.length}`);
skipped.forEach((line) => console.log(`SKIP ${line}`));

// 改写全仓字符串内路径引用（import/export/vi.mock/动态 import/文档路径）。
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
const files = walk(ROOT, []);
console.log(`扫描引用文件: ${files.length}`);

let replacements = 0;
const touched = new Set();
pairs.forEach(({ oldName, newName }) => {
  const oldBase = oldName.slice(0, oldName.lastIndexOf('.'));
  const newBase = newName.slice(0, newName.lastIndexOf('.'));
  // 字符串/模板/反引号内、以 / 分隔的路径段 basename（避免误伤引号内裸词），可带扩展名。
  const patterns = [
    { re: new RegExp(`(?<=/)${escapeRe(oldName)}(?=["'\`])`, 'gu'), to: newName },
    { re: new RegExp(`(?<=/)${escapeRe(oldBase)}(?=(?:\\.[A-Za-z]+)?["'\`])`, 'gu'), to: newBase },
  ];
  files.forEach((file) => {
    const text = readFileSync(file, 'utf8');
    let next = text;
    patterns.forEach(({ re, to }) => {
      re.lastIndex = 0;
      next = next.replace(re, to);
    });
    if (next !== text) {
      writeFileSync(file, next);
      touched.add(file);
      replacements += 1;
    }
  });
});

console.log(`引用改写文件数: ${touched.size}（命中 ${replacements} 次文件级替换）`);
console.log('完成。下一步：npm run typecheck:web && npm run typecheck:node && npm run test:unit');
console.log(`相对路径示例: ${pairs.slice(0, 3).map((pair) => relative(ROOT, pair.source)).join(', ')}`);
