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
 * @file random.ts
 * @description 2048 使用的确定性随机数工具。
 * @author 鸡哥
 */

/** 基于线性同余算法的确定性随机数生成器，同一随机种子下生成的序列可复现。 */
export default class DeterministicRandom {
  private state: number;

  /**
   * 用指定随机种子初始化内部状态。
   * @param seed - 随机种子，为 0 时按 1 处理，负数按无符号 32 位整数归一化
   */
  constructor(seed: number) {
    const normalized = (seed >>> 0) || 1;
    this.state = normalized;
  }

  /**
   * 生成 [0, bound) 范围内的随机整数。
   * @param bound - 上界（不含），小于等于 1 时直接返回 0
   * @returns [0, bound) 范围内的随机整数
   */
  nextInt(bound: number): number {
    if (bound <= 1) return 0;
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state % bound;
  }

  /**
   * 生成 [0, 1) 范围内的随机小数。
   * @returns [0, 1) 范围内的随机小数
   */
  nextDouble(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 4294967296;
  }

  /**
   * 读取当前内部状态值，可用于存档后续接随机序列。
   * @returns 当前内部状态值
   */
  getState(): number {
    return this.state;
  }
}
