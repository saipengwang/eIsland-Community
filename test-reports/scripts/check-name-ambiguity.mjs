/**
 * @file check-name-ambiguity.mjs
 * @description 检测待重命名 CSS 标识符在 TS/JS 中的非字符串（标识符/属性）用法，
 * 标记跨域歧义名，避免批量替换误伤运行时语义。
 * @author 鸡哥
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const ROOT = process.argv[2];

/** 递归收集脚本文件。 */
function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (!['node_modules', 'dist', '.temp', '.cache', 'target', 'test-reports'].includes(entry)) walk(full, out);
    } else if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.rs'].includes(extname(entry))) {
      out.push(full);
    }
  }
  return out;
}

const log = readFileSync(join(ROOT, 'test-reports/logs/lint-css-v4.log'), 'utf8');
const names = [...new Set([...log.matchAll(/Expected "([.\w]+)" to match/g)].map((m) => m[1].replace(/^\./, '')))];

const files = walk(ROOT);
for (const name of names) {
  const hits = [];
  const word = new RegExp(`\\b${name}\\b`);
  const inString = (line, index) => {
    // 粗判该位置是否处于引号字符串内（单/双引号计数）
    const before = line.slice(0, index);
    const singles = (before.match(/'/g) || []).length;
    const doubles = (before.match(/"/g) || []).length;
    return singles % 2 === 1 || doubles % 2 === 1;
  };
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const match = word.exec(lines[i]);
      if (match && !inString(lines[i], match.index)) {
        hits.push(`${file.replace(ROOT, '')}:${i + 1}: ${lines[i].trim().slice(0, 90)}`);
        if (hits.length >= 3) break;
      }
    }
    if (hits.length >= 3) break;
  }
  if (hits.length > 0) {
    console.log(`歧义 ${name}:`);
    for (const hit of hits) console.log(`  ${hit}`);
  }
}
console.log('检测完成');
