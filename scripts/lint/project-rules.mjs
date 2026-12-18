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
 * @file project-rules.mjs
 * @description 补充通用插件无法表达的项目版权、文件头和类方法注释要求
 * @author 鸡哥
 */

export default {
  rules: {
    'shorthand-first': {
      meta: {
        type: 'suggestion',
        schema: [],
        fixable: 'code',
        messages: { order: '§3.3：对象简写属性必须放在其他属性之前。' },
      },
      create(context) {
        const { sourceCode } = context;
        // 值表达式无求值副作用时，属性重排才不改变语义（shorthand 提前只改变读标识符的相对顺序）。
        const isSideEffectFree = (expr) => {
          if (!expr) return false;
          if (expr.type === 'Identifier' || expr.type === 'Literal' || expr.type === 'ThisExpression'
            || expr.type === 'FunctionExpression' || expr.type === 'ArrowFunctionExpression') return true;
          if (expr.type === 'UnaryExpression') return isSideEffectFree(expr.argument);
          if (expr.type === 'TemplateLiteral') return expr.expressions.every((item) => isSideEffectFree(item));
          if (expr.type === 'ConditionalExpression') {
            return isSideEffectFree(expr.test) && isSideEffectFree(expr.consequent) && isSideEffectFree(expr.alternate);
          }
          if (expr.type === 'LogicalExpression') return isSideEffectFree(expr.left) && isSideEffectFree(expr.right);
          if (expr.type === 'BinaryExpression') return isSideEffectFree(expr.left) && isSideEffectFree(expr.right);
          if (expr.type === 'TSAsExpression' || expr.type === 'TSNonNullExpression' || expr.type === 'TSSatisfiesExpression') {
            return isSideEffectFree(expr.expression);
          }
          if (expr.type === 'ObjectExpression') {
            return expr.properties.every((item) => item.type === 'Property' && !item.computed && isSideEffectFree(item.value));
          }
          if (expr.type === 'ArrayExpression') {
            return expr.elements.every((item) => item && item.type !== 'SpreadElement' && isSideEffectFree(item));
          }
          return false;
        };
        // 重排只在安全形态下自动修：无 spread（覆盖语义）、无注释（注释会留原地错位）、无 computed、值无副作用。
        const buildFix = (fixer, node) => {
          const {properties} = node;
          if (properties.some((item) => item.type !== 'Property' || item.computed)) return null;
          if (sourceCode.getCommentsInside(node).length > 0) return null;
          if (!properties.every((item) => isSideEffectFree(item.value))) return null;
          const sorted = [...properties].sort((a, b) => Number(!a.shorthand) - Number(!b.shorthand));
          // 各属性文本写回各自槽位范围，逗号与注释等间隙留在原地。
          return properties.map((slot, index) => fixer.replaceText(slot, sourceCode.getText(sorted[index])));
        };
        return {
          ObjectExpression(node) {
            const violations = [];
            let hasLonghand = false;
            node.properties.forEach((property) => {
              if (property.shorthand && hasLonghand) violations.push(property);
              if (!property.shorthand) hasLonghand = true;
            });
            violations.forEach((property, index) => {
              // 同一对象只在首个违规上携带整体重排 fix，避免同一范围重复替换。
              context.report({
                node: property,
                messageId: 'order',
                fix: index === 0 ? (fixer) => buildFix(fixer, node) : undefined,
              });
            });
          },
        };
      },
    },
    filename: {
      meta: {
        type: 'suggestion',
        schema: [],
        messages: { name: '§3.20：文件名使用 camelCase 或 kebab-case；允许 .config/.test/.d 等点分隔后缀。' },
      },
      /**
       * 创建文件名规则的 AST 监听器，校验每个源文件名是否为 camelCase 或 kebab-case 分段
       * @param context - ESLint 规则上下文，用于获取文件名并报告违规
       * @returns 包含 Program 监听器的规则监听对象
       */
      create(context) {
        return {
          Program(node) {
            const name = context.filename.replaceAll('\\', '/').split('/').at(-1);
            if (!name.startsWith('<') && !name.split('.').every((part) => /^[a-z][a-zA-Z0-9]*(?:-[a-z0-9]+)*$/u.test(part))) {
              context.report({ node, messageId: 'name' });
            }
          },
        };
      },
    },
    'file-header': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          copyright: '文件最顶部必须包含 eIsland、仓库地址、Copyright (C) 和 GPL-3.0 版权声明。',
          header: '代码前缺少文件级 JSDoc，需包含 @file、@description 和 @author。',
          file: '文件级 JSDoc 必须包含非空 @file。',
          description: '文件级 JSDoc 必须包含非空 @description，允许多行说明。',
          author: '文件级 JSDoc 的每个 @author 必须统一填写 鸡哥。',
        },
      },
      create(context) {
        return {
          Program(node) {
            const { sourceCode } = context;
            const comments = sourceCode.getAllComments();
            const [first] = comments;
            if (!first || first.type !== 'Block'
              || sourceCode.text.slice(0, first.range[0]).trim()
              || !/eIsland/u.test(first.value)
              || !/https:\/\/github\.com\/JNTMTMTM\/eIsland/u.test(first.value)
              || !/Copyright \(C\)/u.test(first.value)
              || !/GPL-3\.0|GNU General Public License[\s\S]*version 3/u.test(first.value)) {
              context.report({ node, messageId: 'copyright' });
            }
            const codeStart = node.body[0]?.range[0] ?? sourceCode.text.length;
            const header = comments.find((comment) => comment.range[0] < codeStart
              && comment.type === 'Block' && comment.value.startsWith('*')
              && /^\s*\*?\s*@(file|description|author)\b/mu.test(comment.value));
            if (!header) {
              context.report({ node, messageId: 'header' });
              return;
            }
            // 去掉 JSDoc 行前缀后按标签分段，保留多行说明，避免把下一标签当成空值的内容。
            const tags = header.value
              .split(/\r?\n/u)
              .map((line) => line.replace(/^\s*\* ?/u, '').trim())
              .join('\n')
              .trim()
              .split(/\n(?=@)/u)
              .map((block) => /^@(\S+)\s*([\s\S]*)$/u.exec(block))
              .filter(Boolean);
            ['file', 'description', 'author'].forEach((tagName) => {
              const values = tags.filter(([, name]) => name === tagName).map(([, , value]) => value.trim());
              if (values.length === 0 || values.some((value) => !value || (tagName === 'author' && value !== '鸡哥'))) {
                context.report({ loc: header.loc, messageId: tagName });
              }
            });
          },
        };
      },
    },
    'method-jsdoc': {
      meta: {
        type: 'suggestion',
        schema: [],
        messages: { missing: '类方法必须具有 JSDoc；简单 getter/setter 除外。' },
      },
      /**
       * 创建 method-jsdoc 规则的 AST 监听器，检查类方法是否带有 JSDoc 注释块
       * @param context - ESLint 规则上下文，用于读取注释并报告缺失 JSDoc 的方法
       * @returns 包含 MethodDefinition 监听器的规则监听对象
       */
      create(context) {
        return {
          'MethodDefinition[kind="method"]'(node) {
            const comment = context.sourceCode.getCommentsBefore(node).at(-1);
            if (comment?.type !== 'Block' || !comment.value.startsWith('*')) {
              context.report({ node, messageId: 'missing' });
            }
          },
        };
      },
    },
  },
};
