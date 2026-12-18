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
 * @file extract-jsdoc-batches.mjs
 * @description 从 eslint JSON 快照提取 jsdoc 系违规，按文件分组并分批（默认每批 30 文件），
 *   输出批次清单供子代理补真实中文 JSDoc。用法：node test-reports/scripts/extract-jsdoc-batches.mjs <lint.json> [batchSize]
 * @author 鸡哥
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const lintFile = process.argv[2] ?? 'test-reports/logs/lint-e5-base.json';
const batchSize = Number(process.argv[3] ?? 22);
const maxViolations = Number(process.argv[4] ?? 180);

const isJsdoc = (rule) => typeof rule === 'string' && (rule.startsWith('jsdoc/') || rule === 'project/method-jsdoc');

const rows = JSON.parse(readFileSync(join(ROOT, lintFile), 'utf8'));

/** Map<relPath, { total, rules: Map, lines: number[] }> */
const byFile = new Map();
let total = 0;
const byRule = new Map();

rows.forEach((row) => {
  const rel = row.filePath.replaceAll('\\', '/').replace(/^.*\/eIsland\//u, '');
  const hits = row.messages.filter((m) => isJsdoc(m.ruleId));
  if (hits.length === 0) return;
  const entry = byFile.get(rel) ?? { total: 0, rules: new Map(), lines: [] };
  hits.forEach((m) => {
    total += 1;
    entry.total += 1;
    entry.rules.set(m.ruleId, (entry.rules.get(m.ruleId) ?? 0) + 1);
    entry.lines.push(m.line);
    byRule.set(m.ruleId, (byRule.get(m.ruleId) ?? 0) + 1);
  });
  byFile.set(rel, entry);
});

const files = [...byFile.entries()].sort((a, b) => b[1].total - a[1].total);
console.log(`jsdoc 违规总数: ${total}，涉及文件: ${files.length}`);
console.log('\n=== 规则分布 ===');
[...byRule.entries()].sort((a, b) => b[1] - a[1]).forEach(([r, c]) => console.log(`${String(c).padStart(5)}  ${r}`));

// 分批：按违规数均衡，每批 ≤maxViolations 条、≤batchSize 文件
const batches = [];
let current = [];
let currentViolations = 0;
files.forEach(([path, entry]) => {
  const item = {
    path,
    total: entry.total,
    rules: Object.fromEntries([...entry.rules.entries()].sort((a, b) => b[1] - a[1])),
    lines: [...new Set(entry.lines)].sort((a, b) => a - b),
  };
  if (current.length > 0 && (currentViolations + entry.total > maxViolations || current.length >= batchSize)) {
    batches.push(current);
    current = [];
    currentViolations = 0;
  }
  current.push(item);
  currentViolations += entry.total;
});
if (current.length > 0) batches.push(current);
console.log(`\n批次数: ${batches.length}（每批 ≤${batchSize} 文件 / ≤${maxViolations} 违规）`);
batches.forEach((b, i) => {
  const sum = b.reduce((acc, f) => acc + f.total, 0);
  console.log(`  批 ${i + 1}: ${b.length} 文件 / ${sum} 违规`);
});

writeFileSync(join(ROOT, 'test-reports', 'logs', 'jsdoc-batches.json'), JSON.stringify({ total, fileCount: files.length, batches }, null, 2));
console.log('\n批次清单已写入 test-reports/logs/jsdoc-batches.json');
