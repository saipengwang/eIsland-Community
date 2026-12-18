/**
 * @file rename-css-identifiers.mjs
 * @description 将 camelCase 的 CSS 类名/关键帧名批量重命名为 kebab-case。
 * 上下文感知替换：CSS/SCSS 全文词边界替换；HTML 仅 class 属性值与 style 属性内；
 * TS/JS/TSX/JSX/Vue 仅字符串字面量内（避免误伤同名 JS 标识符）。
 * @author 鸡哥
 */

import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const ROOT = process.argv[2];
const DRY = process.argv.includes('--dry');

/** camelCase 转 kebab-case。 */
function toKebab(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/** 递归收集目标文件。 */
function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (!['node_modules', 'dist', '.temp', '.cache', 'target', 'test-reports'].includes(entry)) walk(full, out);
    } else if (['.css', '.scss', '.html', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.vue'].includes(extname(entry))) {
      out.push(full);
    }
  }
  return out;
}

// 从 stylelint 日志提取违规名（lint-css-v4.log）。
// 仅取关键帧名（无点前缀）；类名（.xxx）与 JS 标识符/状态枚举存在配对语义，
// 交由 stylelint 命名模式处理，不在此批量重命名。
const log = readFileSync(join(ROOT, 'test-reports/logs/lint-css-v4.log'), 'utf8');
const names = [...new Set([...log.matchAll(/Expected "([.\w]+)" to match/g)].map((m) => m[1]))]
  .filter((name) => !name.startsWith('.'));
const map = new Map(names.map((name) => [name, toKebab(name)]));
console.log(`重命名映射 ${map.size} 个`);

const files = walk(ROOT);
let changed = 0;
for (const file of files) {
  // 跳过第三方资源与 SDK 模板
  if (file.includes('test-reports') || file.includes('qishui-auth-v6') || file.includes(`${join('sdk')}`)) continue;
  let text = readFileSync(file, 'utf8');
  const original = text;
  const ext = extname(file);
  for (const [from, to] of map) {
    const word = new RegExp(`\\b${from}\\b`, 'g');
    if (ext === '.css' || ext === '.scss') {
      // CSS 内这些词只作为类名/关键帧名/animation 引用出现
      text = text.replace(word, to);
    } else if (ext === '.html') {
      // class 属性值内 + style 属性内（animation 引用）
      text = text.replace(/(class\s*=\s*"[^"]*")/g, (seg) => seg.replace(word, to));
      text = text.replace(/(class\s*=\s*'[^']*')/g, (seg) => seg.replace(word, to));
      text = text.replace(/(style\s*=\s*"[^"]*")/g, (seg) => seg.replace(word, to));
    } else {
      // TS/JS/Vue：仅字符串字面量内替换（单引号/双引号/模板静态段）
      text = text.replace(/('[^'\n]*'|"[^"\n]*")/g, (seg) => seg.replace(word, to));
    }
  }
  if (text !== original) {
    if (!DRY) writeFileSync(file, text, 'utf8');
    changed++;
    console.log(`  ${DRY ? '[dry] ' : ''}修改: ${file}`);
  }
}
console.log(`共 ${changed} 个文件${DRY ? '（dry-run 未写入）' : '已修改'}`);
