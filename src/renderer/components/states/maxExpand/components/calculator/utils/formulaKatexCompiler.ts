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
 */

/**
 * @file formulaKatexCompiler.ts
 * @description 将结构化公式编译为 KaTeX TeX 与可交互锚点。
 * @author 鸡哥
 */

import { getStructureSlotOrder } from './formulaDocumentUtils';
import { readFunctionOpenToken } from './formulaCursorUtils';
import { findClosingParenthesis } from './expressionUtils';
import type {
  FormulaCursor,
  FormulaDocument,
  FormulaPathStep,
  FormulaSegment,
  FormulaSlotName,
  FormulaStructure,
} from '../types/calculatorTypes';

export interface FormulaKatexAnchor {
  id: string;
  kind: 'token' | 'slot';
  start: FormulaCursor;
  end: FormulaCursor;
}

export interface FormulaKatexCompilation {
  tex: string;
  anchors: FormulaKatexAnchor[];
}

const FUNCTION_COMMANDS: Record<string, string> = {
  abs: '\\operatorname{abs}',
  arccos: '\\arccos',
  arctan: '\\arctan',
  arcsin: '\\arcsin',
  cos: '\\cos',
  exp: '\\exp',
  ln: '\\ln',
  log: '\\log',
  sin: '\\sin',
  sqrt: '\\operatorname{sqrt}',
  tan: '\\tan',
};

function emptyDocument(): FormulaDocument {
  return { segments: [{ type: 'text', value: '' }] };
}

function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/[{}]/g, '\\$&')
    .replace(/([#$%&_])/g, '\\$1')
    .replace(/×/g, '\\times ')
    .replace(/÷/g, '\\div ')
    .replace(/π/g, '\\pi ');
}

function cursorAt(path: FormulaPathStep[], segmentIndex: number, offset: number): FormulaCursor {
  return { path, segmentIndex, offset };
}

class FormulaKatexCompiler {
  private nextAnchorId = 1;

  private readonly anchors: FormulaKatexAnchor[] = [];

  /**
   * 将公式文档编译为 KaTeX TeX 字符串，并收集编译过程中生成的光标锚点。
   * @param document - 结构化公式文档
   * @returns KaTeX TeX 字符串与可交互锚点列表
   */
  compile(document: FormulaDocument): FormulaKatexCompilation {
    return { tex: this.compileDocument(document, []), anchors: this.anchors };
  }

  /**
   * 递归编译公式文档的全部片段为 KaTeX TeX。
   * @param document - 结构化公式文档
   * @param path - 当前文档在公式树中的路径，用于生成锚点光标
   * @returns 拼接后的 KaTeX TeX 字符串
   */
  private compileDocument(document: FormulaDocument, path: FormulaPathStep[]): string {
    return document.segments.map((segment, segmentIndex) => this.compileSegment(segment, segmentIndex, path)).join('');
  }

  /**
   * 编译单个文档片段：文本片段转义并附加锚点，结构片段按结构类型编译。
   * @param segment - 文本或结构片段
   * @param segmentIndex - 片段在文档中的下标
   * @param path - 所属文档在公式树中的路径
   * @returns 该片段对应的 KaTeX TeX 字符串
   */
  private compileSegment(segment: FormulaSegment, segmentIndex: number, path: FormulaPathStep[]): string {
    if (segment.type === 'text') {
      if (segment.value.length === 0) {
        const cursor = cursorAt(path, segmentIndex, 0);
        return this.withAnchor('token', cursor, cursor, '\\phantom{\\rule{0.04em}{0.7em}}');
      }
      return this.compileText(segment.value, path, segmentIndex, 0);
    }
    return this.compileStructure(segment.value, segmentIndex, path);
  }

  /**
   * 按结构类型（换底对数、分式、求和、积分、导数、根式等）编译为对应的 KaTeX 命令模板，各槽位递归编译。
   * @param structure - 公式结构节点
   * @param structureIndex - 结构片段在文档中的下标
   * @param path - 所属文档在公式树中的路径
   * @returns 该结构对应的 KaTeX TeX 字符串
   */
  private compileStructure(structure: FormulaStructure, structureIndex: number, path: FormulaPathStep[]): string {
    const slot = (name: FormulaSlotName): string => this.compileSlot(structure, structureIndex, path, name);
    switch (structure.kind) {
      case 'logn': return `\\log_{${slot('base')}}\\left(${slot('value')}\\right)`;
      case 'fraction': return `\\frac{${slot('numerator')}}{${slot('denominator')}}`;
      case 'sum': return `\\sum_{${slot('lower')}}^{${slot('upper')}} ${slot('body')}`;
      case 'integral': return `\\int_{${slot('lower')}}^{${slot('upper')}} ${slot('body')}\\,dx`;
      case 'derivative': return `\\frac{d}{dx}\\left(${slot('body')}\\right)\\bigg|_{x=${slot('point')}}`;
      case 'sqrt': return `\\sqrt{${slot('radicand')}}`;
      case 'root': return `\\sqrt[${slot('index')}]{${slot('radicand')}}`;
    }
  }

  /**
   * 编译结构节点的指定槽位内容；槽位为空时输出占位方框锚点。
   * @param structure - 公式结构节点
   * @param structureIndex - 结构片段在文档中的下标
   * @param path - 所属文档在公式树中的路径
   * @param name - 槽位名称
   * @returns 该槽位对应的 KaTeX TeX 字符串
   */
  private compileSlot(
    structure: FormulaStructure,
    structureIndex: number,
    path: FormulaPathStep[],
    name: FormulaSlotName,
  ): string {
    const slotPath = [...path, { segmentIndex: structureIndex, slot: name }];
    const document = structure.slots[name] ?? emptyDocument();
    if (this.isEmpty(document)) {
      const cursor = cursorAt(slotPath, 0, 0);
      return this.withAnchor('slot', cursor, cursor, '\\square');
    }
    return this.compileDocument(document, slotPath);
  }

  /**
   * 将纯文本逐字符编译为 KaTeX：识别 cbrt 调用转为三次根式、函数名转为对应命令、^ 指数转为上标，并为每个 token 生成光标锚点。
   * @param value - 待编译的文本内容
   * @param path - 所属文档在公式树中的路径
   * @param segmentIndex - 文本片段在文档中的下标
   * @param baseOffset - 该文本在片段中的起始偏移，用于计算锚点绝对位置
   * @returns 该文本对应的 KaTeX TeX 字符串
   */
  private compileText(value: string, path: FormulaPathStep[], segmentIndex: number, baseOffset: number): string {
    let result = '';
    let offset = 0;
    while (offset < value.length) {
      const token = readFunctionOpenToken(value, offset);
      if (token) {
        const start = cursorAt(path, segmentIndex, baseOffset + offset);
        const functionName = token.slice(0, -1);
        if (functionName === 'cbrt') {
          const openIndex = offset + token.length - 1;
          const closeIndex = findClosingParenthesis(value, openIndex);
          if (closeIndex >= 0) {
            const argument = value.slice(openIndex + 1, closeIndex);
            const argumentTex = argument
              ? this.compileText(argument, path, segmentIndex, baseOffset + openIndex + 1)
              : this.withAnchor(
                'slot',
                cursorAt(path, segmentIndex, baseOffset + openIndex + 1),
                cursorAt(path, segmentIndex, baseOffset + openIndex + 1),
                '\\square',
              );
            const end = cursorAt(path, segmentIndex, baseOffset + closeIndex + 1);
            result += this.withAnchor('token', start, end, `\\sqrt[3]{${argumentTex}}`);
            offset = closeIndex + 1;
            continue;
          }
        }
        const end = cursorAt(path, segmentIndex, baseOffset + offset + token.length);
        const command = FUNCTION_COMMANDS[functionName];
        const functionTex = command ?? `\\operatorname{${escapeText(functionName)}}`;
        result += this.withAnchor('token', start, end, `${functionTex}(`);
        offset += token.length;
        continue;
      }

      if (value[offset] === '^') {
        const next = value[offset + 1];
        if (next === '(') {
          const close = findClosingParenthesis(value, offset + 1);
          if (close >= 0) {
            const exponent = value.slice(offset + 2, close);
            const exponentTex = exponent
              ? this.compileText(exponent, path, segmentIndex, baseOffset + offset + 2)
              : this.withAnchor(
                'slot',
                cursorAt(path, segmentIndex, baseOffset + offset + 2),
                cursorAt(path, segmentIndex, baseOffset + offset + 2),
                '\\square',
              );
            result += `^{${exponentTex}}`;
            offset = close + 1;
            continue;
          }
        }
        if (next) {
          const start = cursorAt(path, segmentIndex, baseOffset + offset + 1);
          const end = cursorAt(path, segmentIndex, baseOffset + offset + 2);
          result += `^{${this.withAnchor('token', start, end, escapeText(next))}}`;
          offset += 2;
          continue;
        }
      }

      const start = cursorAt(path, segmentIndex, baseOffset + offset);
      const end = cursorAt(path, segmentIndex, baseOffset + offset + 1);
      result += this.withAnchor('token', start, end, escapeText(value[offset]));
      offset += 1;
    }
    return result;
  }

  /**
   * 为一段 KaTeX 输出登记光标锚点，返回带 htmlData 锚点 ID 包裹的 TeX。
   * @param kind - 锚点类型（token 或 slot）
   * @param start - 锚点起始光标位置
   * @param end - 锚点结束光标位置
   * @param tex - 被包裹的 KaTeX TeX 片段
   * @returns 带锚点标记的 KaTeX TeX 字符串
   */
  private withAnchor(kind: FormulaKatexAnchor['kind'], start: FormulaCursor, end: FormulaCursor, tex: string): string {
    const id = String(this.nextAnchorId++);
    this.anchors.push({ id, kind, start, end });
    return `\\htmlData{formula-anchor=${id}}{${tex}}`;
  }

  /**
   * 判断公式文档是否为空（仅含一个空文本片段）。
   * @param document - 结构化公式文档
   * @returns 文档为空返回 true，否则返回 false
   */
  private isEmpty(document: FormulaDocument): boolean {
    return document.segments.length === 1
      && document.segments[0].type === 'text'
      && document.segments[0].value.length === 0;
  }
}

/**
 * 将公式文档编译为 KaTeX TeX 和源光标锚点。
 * @param document - 结构化公式文档
 * @returns KaTeX TeX 字符串与可交互锚点
 */
export function compileFormulaToKatex(document: FormulaDocument): FormulaKatexCompilation {
  return new FormulaKatexCompiler().compile(document);
}

/**
 * 获取结构节点的 KaTeX 槽位编译顺序。
 * @param structure - 结构节点
 * @returns 结构节点的逻辑槽位名称
 */
export function getKatexSlotOrder(structure: FormulaStructure): FormulaSlotName[] {
  return getStructureSlotOrder(structure.kind);
}
