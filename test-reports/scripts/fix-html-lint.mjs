/**
 * @file fix-html-lint.mjs
 * @description 批量修复 html-validate 报告的属性顺序与 void 自闭合问题。
 * @author 鸡哥
 */

import { readFileSync, writeFileSync } from 'node:fs';

/** 属性排序权重（eisland/document-standards 规则）。 */
function rank(name) {
  if (name === 'class') return 0;
  if (name === 'id' || name === 'name') return 1;
  if (name.startsWith('data-')) return 2;
  if (['src', 'for', 'type', 'href', 'value'].includes(name)) return 3;
  if (name === 'title' || name === 'alt') return 4;
  if (name === 'role' || name.startsWith('aria-')) return 5;
  if (name === 'tabindex') return 6;
  if (name === 'style') return 7;
  return 8;
}

/** 重排单个开标签内的属性顺序，保持各属性原文不变。 */
function reorderAttrs(tag, attrs) {
  const list = [];
  const re = /([^\s=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g;
  let match;
  while ((match = re.exec(attrs))) list.push({ name: match[1], raw: match[0].trim() });
  list.sort((a, b) => rank(a.name) - rank(b.name));
  return `${tag} ${list.map((item) => item.raw).join(' ')}>`;
}

for (const file of process.argv.slice(2)) {
  let text = readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // void 元素去掉自闭合斜杠（html void-style 要求省略结束标签）
  text = text.replace(/(<(?:meta|link|br|img|input|hr)\b[^>]*?)\s*\/>/gi, '$1>');
  // button 开标签属性按规则顺序重排
  text = text.replace(/<button\b([^>]*?)\/?>/gi, (full, attrs) => reorderAttrs('<button', attrs));
  writeFileSync(file, text, 'utf8');
  console.log(`fixed: ${file}`);
}
