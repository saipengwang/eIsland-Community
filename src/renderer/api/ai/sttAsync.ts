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
 * @file sttAsync.ts
 * @description 语音识别链路的异步超时工具，避免 IPC / 网络挂起时
 *              状态文本永久停留在“正在连接”。
 * @author 鸡哥
 */

/**
 * 给 Promise 加超时：超时后以中文错误信息 reject。
 * @param promise - 目标 Promise。
 * @param ms - 超时毫秒数。
 * @param message - 超时时抛出的错误信息。
 * @returns 与原 Promise 相同结果的 Promise。
 * @throws 超时或原 Promise 失败。
 */
export default async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((...executor) => {
    const [, rejectTimeout] = executor;
    timer = setTimeout(() => rejectTimeout(new Error(message)), ms);
  });
  try {
    const result = await Promise.race([promise, timeoutPromise]);
    return result;
  } finally {
    // race 内部已给原 promise 挂了 rejection handler，这里只需清理定时器
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
