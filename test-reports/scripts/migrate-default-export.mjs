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
 * @file migrate-default-export.mjs
 * @description import-x/prefer-default-export 迁移 codemod：单具名导出 → default 导出，
 *   同步改写全部消费方（静态 import / re-export / lazy .then / await import / import * as / vi.mock 工厂 key）。
 *   用法：node test-reports/scripts/migrate-default-export.mjs [--apply]（默认 dry-run 只输出报告）
 * @author 鸡哥
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const LINT_JSON = join(ROOT, 'test-reports', 'logs', 'lint-after-fix2.json');
const APPLY = process.argv.includes('--apply');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'build', 'coverage', '.git', 'target', 'test-reports', '.codegraph', '.temp', '.cache']);
const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

const walk = (dir, files) => {
  readdirSync(dir).forEach((entry) => {
    if (SKIP_DIRS.has(entry)) return;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full, files);
    } else if (CODE_EXT.has(entry.slice(entry.lastIndexOf('.')))) {
      files.push(full);
    }
  });
  return files;
};

const escapeRe = (text) => text.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const rel = (file) => file.slice(ROOT.length + 1).replaceAll('\\', '/');

/** 模块解析：相对 spec → 绝对文件路径（大小写不敏感命中即算） */
const resolveSpec = (fromFile, spec) => {
  if (!spec.startsWith('.')) return null;
  const base = normalize(join(dirname(fromFile), spec));
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}.mjs`, `${base}.cjs`,
    join(base, 'index.ts'), join(base, 'index.tsx'), join(base, 'index.js'), join(base, 'index.jsx'), join(base, 'index.mjs')];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return normalize(candidate);
  }
  return null;
};

// ── 阶段 1：解析迁移集（lint 违规行 → 导出形态/导出名） ──────────────────────────
const lint = JSON.parse(readFileSync(LINT_JSON, 'utf8'));
/** Map<归一化路径小写, { file, exportedName, localName, kind, line }> */
const migrateSet = new Map();
const parseSkipped = [];

lint.forEach((row) => {
  const hits = row.messages.filter((message) => message.ruleId === 'import-x/prefer-default-export');
  if (hits.length !== 1) return;
  const text = readFileSync(row.filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  const start = hits[0].line - 1;
  // export { ... } 可能跨行：取违规行起最多 6 行拼接解析
  const block = lines.slice(start, start + 6).join('\n').trimStart();

  let match;
  if ((match = block.match(/^export\s+(?:async\s+)?function\s*\*?\s*([\w$]+)/u))) {
    migrateSet.set(normalize(row.filePath).toLowerCase(), { file: row.filePath, exportedName: match[1], localName: match[1], kind: 'function', line: start + 1 });
  } else if ((match = block.match(/^export\s+class\s+([\w$]+)/u))) {
    migrateSet.set(normalize(row.filePath).toLowerCase(), { file: row.filePath, exportedName: match[1], localName: match[1], kind: 'class', line: start + 1 });
  } else if ((match = block.match(/^export\s+(?:const|let|var)\s+([\w$]+)/u))) {
    migrateSet.set(normalize(row.filePath).toLowerCase(), { file: row.filePath, exportedName: match[1], localName: match[1], kind: 'const', line: start + 1 });
  } else if ((match = block.match(/^export\s*(?:type\s*)?\{\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*,?\s*\}\s*from\s*['"]([^'"]+)['"]/u))) {
    migrateSet.set(normalize(row.filePath).toLowerCase(), { file: row.filePath, exportedName: match[2] ?? match[1], localName: match[1], kind: 'reexport', line: start + 1 });
  } else if ((match = block.match(/^export\s*(?:type\s*)?\{\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*,?\s*\}(?!\s*from)/u))) {
    migrateSet.set(normalize(row.filePath).toLowerCase(), { file: row.filePath, exportedName: match[2] ?? match[1], localName: match[1], kind: 'local', line: start + 1 });
  } else {
    parseSkipped.push(`${rel(row.filePath)}:${start + 1} :: ${block.slice(0, 90).replaceAll('\n', ' ')}`);
  }
});

console.log(`迁移集: ${migrateSet.size} 文件，解析失败: ${parseSkipped.length}`);
parseSkipped.forEach((line) => console.log(`  SKIP-PARSE ${line}`));

// ── 阶段 2：导出侧改写（正则定位，避免消费侧改写造成行号漂移） ────────────────────
const rewriteExport = (text, entry) => {
  const localRe = escapeRe(entry.localName);
  let next = text;
  let appendDefault = null;
  if (entry.kind === 'function') {
    next = text.replace(new RegExp(`^export\\s+((?:async\\s+)?function\\s*\\*?\\s+${localRe}\\b)`, 'mu'), 'export default $1');
  } else if (entry.kind === 'class') {
    next = text.replace(new RegExp(`^export\\s+(class\\s+${localRe}\\b)`, 'mu'), 'export default $1');
  } else if (entry.kind === 'const') {
    next = text.replace(new RegExp(`^export\\s+((?:const|let|var)\\s+${localRe}\\b)`, 'mu'), '$1');
    appendDefault = entry.localName;
  } else if (entry.kind === 'reexport') {
    // export { X [as Y] } from './y'：源模块若也迁移（只剩 default）→ export { default } from './y'；否则 export { X as default } from './y'
    next = text.replace(
      new RegExp(`^(\\s*export\\s*)(type\\s*)?\\{\\s*${localRe}(?:\\s+as\\s+[\\w$]+)?\\s*,?\\s*\\}(\\s*from\\s*['"])([^'"]+)(['"])`, 'mu'),
      (all, head, typeKw, fromHead, spec, quote) => {
        const resolved = resolveSpec(entry.file, spec);
        const srcMigrated = resolved && migrateSet.has(resolved.toLowerCase());
        return srcMigrated
          ? `${head}${typeKw ?? ''}{ default }${fromHead}${spec}${quote}`
          : `${head}${typeKw ?? ''}{ ${entry.localName} as default }${fromHead}${spec}${quote}`;
      },
    );
  } else if (entry.kind === 'local') {
    next = text.replace(
      new RegExp(`^(\\s*export\\s*)(type\\s*)?\\{\\s*${localRe}(?:\\s+as\\s+[\\w$]+)?\\s*,?\\s*\\}(?!\\s*from)`, 'mu'),
      (_all, head, typeKw) => `${head}${typeKw ?? ''}{ ${entry.localName} as default }`,
    );
  }
  if (next === text) console.error(`EXPORT-REWRITE-FAILED ${rel(entry.file)} (${entry.kind} ${entry.localName})`);
  if (appendDefault) next = next.replace(/\s*$/u, '') + `\n\nexport default ${appendDefault};\n`;
  return next;
};

// ── 阶段 3：消费侧改写 ───────────────────────────────────────────────────────────
const report = { imports: 0, reexports: 0, ns: 0, lazyThen: 0, awaitImport: 0, viMock: 0, starFrom: [], aliasSpec: [] };
const codeFiles = walk(ROOT, []);
console.log(`扫描消费方文件: ${codeFiles.length}`);

codeFiles.forEach((file) => {
  const key = normalize(file).toLowerCase();
  const self = migrateSet.get(key);
  let text = readFileSync(file, 'utf8');
  const original = text;
  const issues = [];

  // 全量改写合并处理：对每个被引用的迁移模块逐一替换
  migrateSet.forEach((entry, entryKey) => {
    const name = entry.exportedName;
    const nameRe = escapeRe(name);

    // 1) 静态 import：import [type] { name [as A] } [ , 其他specifier(异常) ] from '<spec>'
    //    spec 解析命中 entry.file 才替换；单导出模块的 named import 列表应只含一个 specifier
    const importRe = new RegExp(`import\\s+(type\\s+)?\\{([^}]*)\\}\\s*from\\s*(['"])([^'"]+)\\3`, 'gu');
    text = text.replace(importRe, (all, typeKw, specifiers, quote, spec) => {
      const resolved = resolveSpec(file, spec);
      if (!resolved || resolved.toLowerCase() !== entryKey) return all;
      const inner = specifiers.trim().replace(/,\s*$/u, '');
      const one = inner.match(new RegExp(`^(type\\s+)?${nameRe}(?:\\s+as\\s+([\\w$]+))?$`, 'u'));
      if (!one) {
        issues.push(`多/异 specifier 未改: ${all.replaceAll('\n', ' ').slice(0, 120)}`);
        return all;
      }
      const local = one[2] ?? name;
      report.imports += 1;
      return `import ${typeKw ?? ''}${one[1] ?? ''}${local} from ${quote}${spec}${quote}`.replace('import  ', 'import ');
    });

    // 2) 消费侧 re-export（该文件自身不是迁移集时）：export { name [as B] } from '<spec>'
    if (!self) {
      const reexportRe = new RegExp(`export\\s*(type\\s*)?\\{\\s*${nameRe}(?:\\s+as\\s+([\\w$]+))?\\s*,?\\s*\\}\\s*from\\s*(['"])([^'"]+)\\3`, 'gu');
      text = text.replace(reexportRe, (all, typeKw, alias, quote, spec) => {
        const resolved = resolveSpec(file, spec);
        if (!resolved || resolved.toLowerCase() !== entryKey) return all;
        report.reexports += 1;
        return `export ${typeKw ?? ''}{ default as ${alias ?? name} } from ${quote}${spec}${quote}`;
      });
    }

    // 3) lazy .then 简化：import('<spec>').then((P) => ({ default: P.name })) → import('<spec>')
    const lazyRe = new RegExp(`import\\((['"\`])([^'"\`]+)\\1\\)\\.then\\(\\((\\w+)\\)\\s*=>\\s*\\(\\{\\s*default:\\s*\\3\\.${nameRe}\\s*\\}\\)\\)`, 'gu');
    text = text.replace(lazyRe, (all, quote, spec) => {
      const resolved = resolveSpec(file, spec);
      if (!resolved || resolved.toLowerCase() !== entryKey) return all;
      report.lazyThen += 1;
      return `import(${quote}${spec}${quote})`;
    });

    // 4) 命名空间导入后取具名属性：import * as ns from '<spec>' + ns.name → ns.default
    const nsRe = new RegExp(`import\\s+\\*\\s+as\\s+(\\w+)\\s+from\\s*(['"])([^'"]+)\\2`, 'gu');
    let nsMatch;
    while ((nsMatch = nsRe.exec(text)) !== null) {
      const resolved = resolveSpec(file, nsMatch[3]);
      if (!resolved || resolved.toLowerCase() !== entryKey) continue;
      const ns = nsMatch[1];
      const propRe = new RegExp(`\\b${escapeRe(ns)}\\.${nameRe}\\b`, 'gu');
      const before = text;
      text = text.replace(propRe, `${ns}.default`);
      if (text !== before) report.ns += 1;
      issues.push(`namespace 访问已改 ${ns}.${name} → ${ns}.default`);
    }

    // 5) 动态 import 取属性：const { name [as A] } = await import('<spec>') / const V = await import(...) + V.name
    const dynDestructRe = new RegExp(`(const|let|var)\\s+\\{\\s*(type\\s+)?${nameRe}(?:\\s+as\\s+(\\w+))?\\s*\\}\\s*=\\s*await\\s+import\\((['"])([^'"]+)\\4\\)`, 'gu');
    text = text.replace(dynDestructRe, (all, kw, typeKw, alias, quote, spec) => {
      const resolved = resolveSpec(file, spec);
      if (!resolved || resolved.toLowerCase() !== entryKey) return all;
      report.awaitImport += 1;
      const local = alias ?? name;
      return `${kw} ${local} = (await import(${quote}${spec}${quote})).default`;
    });
    const dynVarRe = new RegExp(`(const|let|var)\\s+(\\w+)\\s*=\\s*await\\s+import\\((['"])([^'"]+)\\3\\)`, 'gu');
    let dynMatch;
    while ((dynMatch = dynVarRe.exec(text)) !== null) {
      const resolved = resolveSpec(file, dynMatch[4]);
      if (!resolved || resolved.toLowerCase() !== entryKey) continue;
      const ns = dynMatch[2];
      const propRe = new RegExp(`\\b${escapeRe(ns)}\\.${nameRe}\\b`, 'gu');
      const before = text;
      text = text.replace(propRe, `${ns}.default`);
      if (text !== before) {
        report.awaitImport += 1;
        issues.push(`await import 变量属性已改 ${ns}.${name} → ${ns}.default`);
      }
    }

    // 6) vi.mock 工厂 key：vi.mock('<spec>', () => ({ name: ... })) → ({ default: ... })（同文本形态；跨行记 issues）
    const viLineRe = new RegExp(`vi\\.mock\\((['"])([^'"]+)\\1\\s*,\\s*(?:async\\s*)?\\([^)]*\\)\\s*=>\\s*\\(\\{[^}]*?\\b${nameRe}(?=\\s*[:,}])`, 'gu');
    text = text.replace(viLineRe, (all, quote, spec, offset, whole) => {
      const resolved = resolveSpec(file, spec);
      if (!resolved || resolved.toLowerCase() !== entryKey) return all;
      report.viMock += 1;
      const after = whole.slice(offset + all.length);
      const tail = /^\s*:/u.test(after) ? 'default' : `default: ${name}`;
      return all.replace(new RegExp(`\\b${nameRe}$`, 'u'), tail);
    });
    // 跨行 vi.mock 工厂（key 与 vi.mock 不同行）：记录待人工确认
    const viBlockRe = new RegExp(`vi\\.mock\\((['"])([^'"]+)\\1[\\s\\S]{0,400}?=>\\s*[({][\\s\\S]*?\\b${nameRe}\\s*:`, 'gu');
    let viBlock;
    while ((viBlock = viBlockRe.exec(text)) !== null) {
      const resolved = resolveSpec(file, viBlock[2]);
      if (!resolved || resolved.toLowerCase() !== entryKey) continue;
      const snippet = viBlock[0].slice(-60).replaceAll('\n', ' ');
      if (!snippet.includes(`(${name}:`) && !snippet.includes(`( ${name}:`)) {
        issues.push(`疑似跨行 vi.mock 工厂待人工确认: ...${snippet}`);
      }
    }

    // 7) export * from '<spec>' → export { default as name } from '<spec>'（default 不随 export * 转发）
    const starRe = new RegExp(`export\\s+\\*\\s+from\\s*(['"])([^'"]+)\\1`, 'gu');
    text = text.replace(starRe, (all, quote, spec) => {
      const resolved = resolveSpec(file, spec);
      if (!resolved || resolved.toLowerCase() !== entryKey) return all;
      report.starFrom.push(`${rel(file)} → ${spec}`);
      return `export { default as ${name} } from ${quote}${spec}${quote}`;
    });
    // 8) 非相对 spec（别名）无法解析时记录
    const anyImportRe = new RegExp(`from\\s*(['"])([^'"./][^'"]*)\\1`, 'gu');
    let aliasMatch;
    while ((aliasMatch = anyImportRe.exec(text)) !== null) {
      const spec = aliasMatch[2];
      if (/^(?:node:|react|vitest|@)/u.test(spec)) continue;
      if (spec.toLowerCase().includes(entryKey.split(/[\\/]/u).pop().replace(/\.[^.]+$/u, ''))) {
        report.aliasSpec.push(`${rel(file)} :: ${spec}（疑似别名指向迁移模块）`);
      }
    }
  });

  if (issues.length) console.log(`NOTE ${rel(file)}\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
  if (text !== original && APPLY) writeFileSync(file, text);
  if (text !== original) report.touched = (report.touched ?? 0) + 1;
});

// ── 阶段 4：导出侧写入 ───────────────────────────────────────────────────────────
if (APPLY) {
  migrateSet.forEach((entry) => {
    const text = readFileSync(entry.file, 'utf8');
    writeFileSync(entry.file, rewriteExport(text, entry));
  });
  console.log(`导出侧改写: ${migrateSet.size} 文件`);
}

console.log(`\n=== 消费侧改写统计 ${APPLY ? '(已应用)' : '(dry-run)'} ===`);
console.log(`静态 import: ${report.imports}，re-export: ${report.reexports}，lazy .then: ${report.lazyThen}，await import: ${report.awaitImport}，namespace: ${report.ns}，vi.mock 工厂: ${report.viMock}`);
console.log(`受影响文件: ${report.touched ?? 0}`);
console.log(`export * from 改写: ${report.starFrom.length}`);
report.starFrom.slice(0, 20).forEach((line) => console.log(`  ! ${line}`));
console.log(`别名/未解析警告: ${report.aliasSpec.length}`);
report.aliasSpec.slice(0, 20).forEach((line) => console.log(`  ? ${line}`));
