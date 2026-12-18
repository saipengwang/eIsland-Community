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
 * @file aggregate-lint-json.mjs
 * @description 聚合 eslint --format json 输出：按规则/目录统计违规分布，辅助批量清理决策
 * @author 鸡哥
 */

import { readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'test-reports/logs/lint-baseline.json';
const rows = JSON.parse(readFileSync(file, 'utf8'));

const byRule = new Map();
const byDir = new Map();
let total = 0;
let fixable = 0;

rows.forEach((row) => {
  const rel = row.filePath.replaceAll('\\', '/').replace(/^.*\/eIsland\//u, '');
  const dir = rel.includes('/') ? rel.split('/').slice(0, 2).join('/') : '(root)';
  row.messages.forEach((message) => {
    total += 1;
    if (message.fix) fixable += 1;
    const rule = message.ruleId ?? '(parse/fatal)';
    byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
  });
});

console.log(`总违规: ${total}（其中 fixer 可修: ${fixable}）`);
console.log('\n=== 按规则 top 40 ===');
[...byRule.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).forEach(([rule, count]) => {
  console.log(`${String(count).padStart(6)}  ${rule}`);
});

console.log('\n=== 按目录 top 25 ===');
[...byDir.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).forEach(([dir, count]) => {
  console.log(`${String(count).padStart(6)}  ${dir}`);
});

const files = rows.filter((row) => row.messages.length > 0);
console.log(`\n违规文件数: ${files.length}`);
