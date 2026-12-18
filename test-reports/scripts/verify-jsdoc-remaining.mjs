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
 * @file verify-jsdoc-remaining.mjs
 * @description 对 jsdoc-batches.json 涉及的全部文件跑 eslint（--format json），统计仍存 jsdoc 违规的文件并按批标注归属。
 *   用法：node test-reports/scripts/verify-jsdoc-remaining.mjs [输出json路径]
 * @author 鸡哥
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const data = JSON.parse(readFileSync(join(ROOT, 'test-reports', 'logs', 'jsdoc-batches.json'), 'utf8'));

const isJsdoc = (rule) => typeof rule === 'string' && (rule.startsWith('jsdoc/') || rule === 'project/method-jsdoc');

// 文件 → 批次号 映射
const fileToBatch = new Map();
data.batches.forEach((batch, i) => batch.forEach((f) => fileToBatch.set(f.path, i + 1)));

const files = [...fileToBatch.keys()];
console.log(`待核查文件: ${files.length}`);

// 分块跑 eslint 避免命令行过长（Windows ~32k 限制）
const chunkSize = 60;
const remaining = [];
for (let i = 0; i < files.length; i += chunkSize) {
  const chunk = files.slice(i, i + chunkSize);
  console.log(`lint chunk ${i / chunkSize + 1}/${Math.ceil(files.length / chunkSize)}...`);
  let out;
  try {
    out = execFileSync(process.execPath, ['scripts/lint/eslint.mjs', '--format', 'json', ...chunk], {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 1024 * 1024 * 128,
    });
  } catch (error) {
    out = error.stdout?.toString() ?? '';
    if (!out) { console.error(`chunk ${i} 失败: ${error.message}`); continue; }
  }
  const rows = JSON.parse(out);
  rows.forEach((row) => {
    const rel = row.filePath.replaceAll('\\', '/').replace(/^.*\/eIsland\//u, '');
    const hits = row.messages.filter((m) => isJsdoc(m.ruleId));
    if (hits.length === 0) return;
    remaining.push({
      path: rel,
      batch: fileToBatch.get(rel) ?? '(new)',
      total: hits.length,
      rules: Object.fromEntries([...hits.reduce((acc, m) => acc.set(m.ruleId, (acc.get(m.ruleId) ?? 0) + 1), new Map())]),
      lines: [...new Set(hits.map((m) => m.line))].sort((a, b) => a - b),
    });
  });
}

const total = remaining.reduce((acc, f) => acc + f.total, 0);
const byBatch = new Map();
remaining.forEach((f) => byBatch.set(f.batch, (byBatch.get(f.batch) ?? 0) + f.total));
console.log(`\n仍存 jsdoc 违规: ${total} 条 / ${remaining.length} 文件`);
console.log('按批次分布:');
 [...byBatch.entries()].sort((a, b) => (typeof a[0] === 'number' ? a[0] : 999) - (typeof b[0] === 'number' ? b[0] : 999)).forEach(([b, c]) => console.log(`  批 ${b}: ${c} 条`));

const outPath = process.argv[2] ?? 'test-reports/logs/jsdoc-remaining.json';
writeFileSync(join(ROOT, outPath), JSON.stringify(remaining.sort((a, b) => b.total - a.total), null, 2));
console.log(`\n剩余清单已写入 ${outPath}`);
remaining.slice(0, 30).forEach((f) => console.log(`  [批${f.batch}] ${f.path} :: ${f.total}`));
