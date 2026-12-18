/**
 * @file parse-lint-log.mjs
 * @description 解析 ESLint stylish 格式日志，按规则与目录聚合错误数量
 * @author 鸡哥
 */

import { readFileSync } from 'node:fs';

const lines = readFileSync(process.argv[2], 'utf8').split(/\r?\n/);
const byRule = new Map();
const byDir = new Map();
let currentFile = '';
for (const line of lines) {
  if (/^[A-Za-z]:\\/.test(line)) { currentFile = line.trim(); continue; }
  const m = line.match(/^\s+\d+:\d+\s+(error|warning)\s+(.+?)\s+([\w@/.-]+|-)\s*$/);
  if (!m || !currentFile) continue;
  const rule = m[3];
  byRule.set(rule, (byRule.get(rule) ?? 0) + 1);
  const rel = currentFile.replace(/^[A-Za-z]:\\elsland\\eIsland\\/, '').replace(/\\/g, '/');
  const dir = rel.split('/').slice(0, 3).join('/');
  byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
}
const sort = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]);
console.log('=== 按规则 ===');
for (const [k, v] of sort(byRule).slice(0, 40)) console.log(`${v}\t${k}`);
console.log('=== 按目录(前3级) ===');
for (const [k, v] of sort(byDir).slice(0, 40)) console.log(`${v}\t${k}`);
console.log(`总错误行: ${[...byRule.values()].reduce((a, b) => a + b, 0)}`);
