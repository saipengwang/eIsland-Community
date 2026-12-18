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
 * @file filter-lint-rules.mjs
 * @description 从 eslint JSON 快照中过滤指定规则的违规，输出 文件:行 规则 消息。
 *   用法：node test-reports/scripts/filter-lint-rules.mjs <lint.json> <规则名1> [规则名2 ...]
 * @author 鸡哥
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const lintFile = process.argv[2];
const wanted = new Set(process.argv.slice(3));

const rows = JSON.parse(readFileSync(join(ROOT, lintFile), 'utf8'));
rows.forEach((row) => {
  const rel = row.filePath.replaceAll('\\', '/').replace(/^.*\/eIsland\//u, '');
  row.messages.forEach((m) => {
    if (!wanted.has(m.ruleId)) return;
    console.log(`${rel}:${m.line}:${m.column}  ${m.ruleId}  ${m.message}`);
  });
});
