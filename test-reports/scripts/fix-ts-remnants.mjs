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
 * @file fix-ts-remnants.mjs
 * @description prefer-default-export 迁移二轮补丁（错误驱动）：按 typecheck 日志的 TS2339/TS2694 定位
 *   ① `.Name` 属性访问/类型访问 → `.default`（含 (await import('x')).Name 与 typeof import('x').Name）
 *   ② `{ Name } = await import('x')` 解构赋值 → `Name = (await import('x')).default`
 *   用法：node test-reports/scripts/fix-ts-remnants.mjs <typecheck日志> [--apply]
 * @author 鸡哥
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const logPath = process.argv[2];
const APPLY = process.argv.includes('--apply');
if (!logPath) {
  console.error('用法: node fix-ts-remnants.mjs <typecheck日志> [--apply]');
  process.exit(1);
}

const log = readFileSync(logPath, 'utf8');
/** Map<file, Array<{line, col, name, code}>> */
const targets = new Map();
log.split(/\r?\n/).forEach((row) => {
  const match = row.match(/^(.+?)\((\d+),(\d+)\): error (TS2339|TS2694): (?:Property |Namespace .*?member )'([\w$]+)'/u);
  if (!match) return;
  const [, file, line, col, code, name] = match;
  if (!targets.has(file)) targets.set(file, []);
  targets.get(file).push({ line: Number(line), col: Number(col), name, code });
});
let total = 0;
targets.forEach((arr) => { total += arr.length; });
console.log(`目标: ${targets.size} 文件 / ${total} 处`);

let fixed = 0;
const skipped = [];
targets.forEach((items, file) => {
  const abs = resolve(ROOT, file.replaceAll('/', '\\'));
  const lines = readFileSync(abs, 'utf8').split(/\r?\n/);
  items.forEach(({ line, col, name, code }) => {
    const text = lines[line - 1] ?? '';
    const start = col - 1;
    if (text.slice(start, start + name.length) !== name) {
      skipped.push(`${file}(${line},${col}) 定位漂移: ...${text.slice(Math.max(0, start - 20), start + 20)}...`);
      return;
    }
    const before = text.slice(0, start);
    const after = text.slice(start + name.length);
    if (before.endsWith('.')) {
      // ① 属性/类型访问：.Name → .default
      lines[line - 1] = `${before}default${after}`;
      fixed += 1;
    } else if (before.endsWith("['") && after.startsWith("']")) {
      // ①b 类型索引访问：typeof import('x')['Name'] → ['default']
      lines[line - 1] = `${before.slice(0, -2)}['default']${after.slice(2)}`;
      fixed += 1;
    } else if (/=\s*await\s+import\(/u.test(text) && /\{[^}]*$/u.test(before)) {
      // ② 解构赋值：{ Name[ as local] } = await import(...) → local = (await import(...)).default
      const rebuilt = text.replace(
        new RegExp(`\\(?\\s*\\{\\s*${name.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?:\\s*:\\s*(\\w+))?\\s*,?\\s*\\}\\s*=\\s*(await\\s+import\\([\\s\\S]*?\\))\\s*\\)?`, 'u'),
        (_all, alias, importExpr) => `${alias ?? name} = (${importExpr}).default`,
      );
      if (rebuilt === text) {
        skipped.push(`${file}(${line},${col}) 解构形态未识别: ${text.trim().slice(0, 120)}`);
        return;
      }
      lines[line - 1] = rebuilt;
      fixed += 1;
    } else if (/^\s*[\w$]+\s*:\s*[\w$]+\s*,?\s*$/u.test(text)
      && (/^\s*\(\{\s*$/u.test(lines[line - 2] ?? ''))
      && (/^\s*\}\s*=\s*await\s+import\((['"])([^'"]+)\1\)\s*\)\s*;?\s*$/u.test(lines[line] ?? ''))) {
      // ③ 三行跨行解构赋值：({⏎ Name: alias⏎ } = await import('spec')); → alias = (await import('spec')).default;
      const alias = text.match(/^\s*[\w$]+\s*:\s*([\w$]+)/u)?.[1] ?? name;
      const spec = lines[line].match(/import\((['"])([^'"]+)\1\)/u)?.[2] ?? '';
      lines[line - 2] = '';
      lines[line - 1] = `  ${alias} = (await import('${spec}')).default;`;
      lines[line] = '';
      fixed += 1;
    } else {
      skipped.push(`${file}(${line},${col}) [${code}] 形态未识别: ...${text.trim().slice(0, 120)}`);
    }
  });
  if (APPLY) writeFileSync(abs, lines.join('\n'));
});

console.log(`已修: ${fixed}，跳过: ${skipped.length}`);
skipped.forEach((line) => console.log(`  SKIP ${line}`));
