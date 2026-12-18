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
 * @file extract-shorthand-batches.mjs
 * @description 从 eslint JSON 快照提取 project/shorthand-first 违规的文件清单并按违规数均衡分批（≤80 条/批）。
 *   行号可能漂移（仅作参考），实际修复以实时 eslint 定位为准。
 *   用法：node test-reports/scripts/extract-shorthand-batches.mjs <lint.json> [maxPerBatch]
 * @author 鸡哥
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const lintFile = process.argv[2] ?? 'test-reports/logs/lint-e5-base.json';
const maxPerBatch = Number(process.argv[3] ?? 80);

const rows = JSON.parse(readFileSync(join(ROOT, lintFile), 'utf8'));

/** Map<relPath, { total, lines }> */
const byFile = new Map();
let total = 0;

rows.forEach((row) => {
  const rel = row.filePath.replaceAll('\\', '/').replace(/^.*\/eIsland\//u, '');
  const hits = row.messages.filter((m) => m.ruleId === 'project/shorthand-first');
  if (hits.length === 0) return;
  const entry = byFile.get(rel) ?? { total: 0, lines: [] };
  entry.total += hits.length;
  entry.lines.push(...hits.map((m) => m.line));
  byFile.set(rel, entry);
  total += hits.length;
});

const files = [...byFile.entries()].sort((a, b) => b[1].total - a[1].total);
console.log(`shorthand-first 违规总数: ${total}，涉及文件: ${files.length}`);

const batches = [];
let current = [];
let currentCount = 0;
files.forEach(([path, entry]) => {
  if (current.length > 0 && currentCount + entry.total > maxPerBatch) {
    batches.push(current);
    current = [];
    currentCount = 0;
  }
  current.push({ path, total: entry.total, lines: [...new Set(entry.lines)].sort((a, b) => a - b) });
  currentCount += entry.total;
});
if (current.length > 0) batches.push(current);

console.log(`批次数: ${batches.length}（每批 ≤${maxPerBatch} 条）`);
batches.forEach((b, i) => console.log(`  批 ${i + 1}: ${b.length} 文件 / ${b.reduce((acc, f) => acc + f.total, 0)} 条`));

writeFileSync(join(ROOT, 'test-reports', 'logs', 'shorthand-batches.json'), JSON.stringify({ total, batches }, null, 2));
console.log('\n批次清单已写入 test-reports/logs/shorthand-batches.json');
