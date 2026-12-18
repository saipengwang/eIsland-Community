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
 * @file Game2048Board.tsx
 * @description 2048 游戏棋盘渲染组件。
 * @author 鸡哥
 */

import { useTranslation } from 'react-i18next';
import { BOARD, CELL, SIZE, SLIDE_MS } from '../config/constants';
import resolveTilePosition from '../utils/position';
import type { TileData } from '../config/types';
import type { ReactElement, RefObject } from 'react';

function resolveCellStyle(row: number, col: number): { left: number; top: number; width: number; height: number; position: 'absolute' } {
  const position = resolveTilePosition(row, col);
  return {
    left: position.left,
    top: position.top,
    width: CELL,
    height: CELL,
    position: 'absolute',
  };
}

function resolveTileStyle(row: number, col: number): {
  left: number;
  top: number;
  width: number;
  height: number;
  position: 'absolute';
  transition: string;
} {
  const position = resolveTilePosition(row, col);
  return {
    left: position.left,
    top: position.top,
    width: CELL,
    height: CELL,
    position: 'absolute',
    transition: `top ${SLIDE_MS}ms ease, left ${SLIDE_MS}ms ease`,
  };
}

interface Game2048BoardProps {
  boardRef: RefObject<HTMLDivElement | null>;
  tiles: TileData[];
  mergedIds: Set<number>;
  newId: number | null;
  over: boolean;
  onTryAgain: () => void;
}

/**
 * 渲染 2048 棋盘背景格子与全部方块，并在游戏结束时显示重试按钮。
 * @param root0 - 组件入参
 * @param root0.boardRef - 棋盘容器 DOM 引用，供引擎聚焦与手势处理
 * @param root0.tiles - 当前棋盘上的方块数据列表
 * @param root0.mergedIds - 本次移动中被合并的方块 ID 集合，用于播放合并动画
 * @param root0.newId - 本次移动新生成方块的 ID，用于播放出现动画
 * @param root0.over - 游戏是否已结束
 * @param root0.onTryAgain - 点击重试按钮时的回调
 * @returns 2048 棋盘与方块的 React 元素
 */
export default function Game2048Board({
  boardRef,
  tiles,
  mergedIds,
  newId,
  over,
  onTryAgain,
}: Game2048BoardProps): ReactElement {
  const { t } = useTranslation();

  return (
    <div className="g2048-board" ref={boardRef} tabIndex={0} style={{ width: BOARD, height: BOARD }}>
      {Array.from({ length: SIZE * SIZE }, (_, i) => (
        <div key={`bg${i}`}
          className="g2048-cell-bg"
          style={resolveCellStyle(Math.floor(i / SIZE), i % SIZE)}
        />
      ))}
      {tiles.map((tile) => (
        <div key={tile.id}
          className={`g2048-tile g2048-v${Math.min(tile.value, 8192)}${mergedIds.has(tile.id) ? ' g2048-pop' : ''}${tile.id === newId ? ' g2048-appear' : ''}`}
          style={resolveTileStyle(tile.row, tile.col)}
        >
          {tile.value}
        </div>
      ))}
      {over && (
        <div className="g2048-overlay">
          <span className="g2048-overlay-text">{t('miniGameTab.game2048.gameOver')}</span>
          <button className="settings-lyrics-source-btn" type="button" onClick={onTryAgain}>
            {t('miniGameTab.game2048.tryAgain')}
          </button>
        </div>
      )}
    </div>
  );
}
