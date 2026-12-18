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
 * @file test-shorthand-first-fix.mjs
 * @description 验证 project/shorthand-first 自定义规则新增 fixer 的正确性与安全边界
 * @author 鸡哥
 */

import { Linter } from 'eslint';

import project from '../../scripts/lint/project-rules.mjs';

const linter = new Linter();
const config = {
  plugins: { project },
  rules: { 'project/shorthand-first': 'error' },
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
};

/** 用例断言：输入修复后应等于期望输出，且违规数符合预期。 */
const cases = [
  { name: '单交换：longhand 后的 shorthand 前移', code: 'const o = { a: 1, b };', fixed: 'const o = { b, a: 1 };', errors: 1 },
  { name: '稳定分区：多个 shorthand 整体前置', code: 'const o = { a: 1, b, c: 2, d };', fixed: 'const o = { b, d, a: 1, c: 2 };', errors: 2 },
  { name: '多行对象间隙保留', code: 'const o = {\n  a: 1,\n  b,\n};', fixed: 'const o = {\n  b,\n  a: 1,\n};', errors: 1 },
  { name: '安全形态函数值可修', code: 'const o = { fn() {}, a, b: 2, c };', fixed: 'const o = { a, c, fn() {}, b: 2 };', errors: 2 },
  { name: 'spread 不修（覆盖语义）', code: 'const o = { ...rest, a: 1, b };', fixed: 'const o = { ...rest, a: 1, b };', errors: 1 },
  { name: '副作用值不修', code: 'const o = { a: f(), b };', fixed: 'const o = { a: f(), b };', errors: 1 },
  { name: 'computed 不修', code: 'const o = { [k]: 1, b };', fixed: 'const o = { [k]: 1, b };', errors: 1 },
  { name: '注释不修（注释留在原地会错位）', code: 'const o = { a: 1, // 注释\n b };', fixed: 'const o = { a: 1, // 注释\n b };', errors: 1 },
  { name: '模板/三元值可修', code: 'const o = { a: `${x}-${y}`, b: p ? q : r, c };', fixed: 'const o = { c, a: `${x}-${y}`, b: p ? q : r };', errors: 1 },
  { name: '逻辑/比较值可修', code: 'const o = { a: c ?? d, b: e === f, g };', fixed: 'const o = { g, a: c ?? d, b: e === f };', errors: 1 },
  { name: '成员访问不修（可能触发 getter）', code: 'const o = { a: x.y, b };', fixed: 'const o = { a: x.y, b };', errors: 1 },
  { name: '已合规不报', code: 'const o = { b, a: 1 };', fixed: 'const o = { b, a: 1 };', errors: 0 },
  { name: '嵌套安全对象可修', code: 'const o = { a: { x: 1, y }, b };', fixed: 'const o = { b, a: { y, x: 1 } };', errors: 2 },
];

let failed = 0;
cases.forEach((item) => {
  const result = linter.verifyAndFix(item.code, config);
  const problems = linter.verify(item.code, config);
  const ok = result.output === item.fixed && problems.length === item.errors;
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${item.name}\n  输入: ${JSON.stringify(item.code)}\n  期望: ${JSON.stringify(item.fixed)}\n  实际: ${JSON.stringify(result.output)}\n  违规数 期望 ${item.errors} 实际 ${problems.length}`);
  } else {
    console.log(`PASS ${item.name}`);
  }
});

// 嵌套安全对象的内层违规也应被修复（示例中的 2 条违规）。
if (failed > 0) {
  console.error(`共 ${failed} 个用例失败`);
  process.exitCode = 1;
} else {
  console.log('全部用例通过');
}
