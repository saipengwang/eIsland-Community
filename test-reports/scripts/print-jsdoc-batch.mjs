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
 * @file print-jsdoc-batch.mjs
 * @description 打印 jsdoc-batches.json 中指定批次（1 基）的文件清单与违规规则/行号，供子代理自助取任务。
 *   用法：node test-reports/scripts/print-jsdoc-batch.mjs <batchIndex1based>
 * @author 鸡哥
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const index = Number(process.argv[2]);
const data = JSON.parse(readFileSync(join(ROOT, 'test-reports', 'logs', 'jsdoc-batches.json'), 'utf8'));

if (!Number.isInteger(index) || index < 1 || index > data.batches.length) {
  console.error(`批次号须在 1..${data.batches.length}`);
  process.exit(1);
}

const batch = data.batches[index - 1];
const total = batch.reduce((acc, f) => acc + f.total, 0);
console.log(`批次 ${index}：${batch.length} 文件 / ${total} 违规`);
console.log('文件清单（相对 eIsland 根；每行后为 规则:次数 @行号）：');
batch.forEach((f) => {
  const rules = Object.entries(f.rules).map(([r, c]) => `${r}:${c}`).join(', ');
  console.log(`  ${f.path}  [${rules}]  @${f.lines.join(',')}`);
});
