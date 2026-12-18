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
 * @file print-remaining-batch.mjs
 * @description 打印 jsdoc-remaining.json 中指定批次号（可多个）的剩余违规文件清单。
 *   用法：node test-reports/scripts/print-remaining-batch.mjs <batch1> [batch2 ...]
 * @author 鸡哥
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const wanted = new Set(process.argv.slice(2).map(Number));
const rows = JSON.parse(readFileSync(join(ROOT, 'test-reports', 'logs', 'jsdoc-remaining.json'), 'utf8'));

const picked = rows.filter((r) => wanted.has(r.batch));
const total = picked.reduce((acc, r) => acc + r.total, 0);
console.log(`批次 [${[...wanted].join(',')}]：${picked.length} 文件 / ${total} 违规`);
picked.forEach((r) => {
  const rules = Object.entries(r.rules).map(([k, v]) => `${k}:${v}`).join(', ');
  console.log(`  ${r.path}  [${rules}]  @${r.lines.join(',')}`);
});
