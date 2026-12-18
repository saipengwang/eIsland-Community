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
 * @file CalcDisplay.tsx
 * @description 计算器结构化公式编辑显示区。
 * @author 鸡哥
 */

import { useEffect, useRef, type ClipboardEvent, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { serializeFormulaDocument } from '../utils/formulaDocumentUtils';
import FormulaExpression from './formulaExpression';
import type { FormulaCursor, FormulaDocument } from '../types/calculatorTypes';
import type { CalculatorErrorCode } from '../utils/calculatorErrorUtils';

interface CalcDisplayProps {
  document: FormulaDocument;
  result: string | null;
  errorCode?: CalculatorErrorCode | null;
  cursor: FormulaCursor;
  fontSize: string;
  hasResult: boolean;
  showValue?: boolean;
  onCursorChange: (cursor: FormulaCursor) => void;
  onMoveEnd: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onPaste?: (event: ClipboardEvent<HTMLDivElement>) => void;
  onCopy?: (event: ClipboardEvent<HTMLDivElement>) => void;
}

/**
 * 渲染可编辑的结构化计算器公式，含公式表达式区与结果展示区
 * @param props - 公式文档、光标位置和编辑回调
 * @param props.document - 当前结构化公式文档
 * @param props.result - 实时计算结果文本，null 表示暂无结果
 * @param props.errorCode - 计算错误码，用于显示对应错误提示
 * @param props.cursor - 公式中的光标位置
 * @param props.fontSize - 表达式区字号
 * @param props.hasResult - 是否以结果模式展示（表达式与结果视觉互换）
 * @param props.showValue - 是否显示结果行，默认显示
 * @param props.onCursorChange - 光标位置变化回调
 * @param props.onMoveEnd - 光标移动到公式末尾的回调
 * @param props.onKeyDown - 显示区键盘按下事件回调
 * @param props.onPaste - 显示区粘贴事件回调
 * @param props.onCopy - 显示区复制事件回调
 * @returns 公式显示区域
 */
export default function CalcDisplay({
  document,
  result,
  errorCode,
  cursor,
  fontSize,
  hasResult,
  showValue = true,
  onCursorChange,
  onMoveEnd,
  onKeyDown,
  onPaste,
  onCopy,
}: CalcDisplayProps): ReactElement {
  const { t } = useTranslation();
  const displayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    displayRef.current?.focus();
  }, []);

  const handleDisplayClick = (): void => {
    displayRef.current?.focus();
    onMoveEnd();
  };

  const handleDisplayFocus = (): void => {
    displayRef.current?.focus();
  };

  return (
    <div className={`calc-display${hasResult ? ' calc-display-has-result' : ''}`}
      ref={displayRef}
      role="textbox"
      tabIndex={0}
      aria-label={t('calculator.display.expression')}
      aria-description={serializeFormulaDocument(document)}
      aria-multiline="false"
      aria-invalid={result === 'Error'}
      onClickCapture={handleDisplayFocus}
      onClick={handleDisplayClick}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onCopy={onCopy}
    >
      <div className={`calc-expression${hasResult ? ' calc-expression-as-result' : ''}`} style={hasResult ? undefined : { fontSize }}>
        <FormulaExpression document={document} cursor={cursor} onCursorChange={onCursorChange} />
      </div>
      {showValue && result !== null && (
        <div className={`calc-value${hasResult ? ' calc-value-as-expression' : ''}${result === 'Error' ? ' calc-value-error' : ''}`} aria-live="polite">
          {result === 'Error' ? t(`calculator.errors.${errorCode ?? 'invalid'}`) : result ?? ' '}
        </div>
      )}
    </div>
  );
}
