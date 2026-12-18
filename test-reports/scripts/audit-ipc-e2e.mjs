/*
 * 审计脚本：IPC 通道安全与健壮性 E2E 验证
 * 用途：以隔离数据目录启动真实 eIsland 进程，经 CDP 对真实 Rust 路由发送畸形与越权请求。
 * 约束：只读业务代码；使用 EISLAND_DATA_DIR / EISLAND_WEBVIEW_DATA_DIR 隔离，不触碰真实用户数据；
 *       不截屏、不注册冲突快捷键、不修改系统设置；测试结束关闭自身启动的进程。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workDir = resolve(root, 'test-reports/e2e-runtime');
const storeDir = resolve(workDir, 'store');
const webviewDir = resolve(workDir, 'webview');
const PORT = 9224;
const results = [];
const pageErrors = [];
let stderr = '';

/**
 * 记录一条审计结果。
 * @param {string} group - 分组。
 * @param {string} name - 用例名。
 * @param {string} verdict - 判定。
 * @param {object} detail - 细节。
 */
function record(group, name, verdict, detail) {
  results.push({ group, name, verdict, detail });
  const mark = verdict === 'PASS' ? '  ok' : verdict === 'FAIL' ? 'FAIL' : 'WARN';
  process.stdout.write(`[${mark}] ${group} / ${name} :: ${JSON.stringify(detail).slice(0, 260)}\n`);
}

/**
 * 启动子进程并收集 stderr。
 * @param {string} cmd - 命令。
 * @param {string[]} args - 参数。
 * @param {object} env - 额外环境。
 * @param {string} cwd - 工作目录。
 * @returns {import('node:child_process').ChildProcess} 进程。
 */
function launch(cmd, args, env, cwd) {
  const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, ...env } });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  return child;
}

/**
 * 等待 HTTP 端点可用。
 * @param {string} url - 地址。
 * @param {number} timeout - 期限毫秒。
 * @returns {Promise<boolean>} 是否可用。
 */
async function waitHttp(url, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch { /* 尚未就绪 */ }
    await delay(250);
  }
  return false;
}

async function main() {
  mkdirSync(storeDir, { recursive: true });
  mkdirSync(webviewDir, { recursive: true });
  writeFileSync(resolve(storeDir, 'island-shape-mode.json'), JSON.stringify('notch'));
  writeFileSync(resolve(storeDir, 'island-scale.json'), '100');

  const alreadyServing = await waitHttp('http://127.0.0.1:1420/html/DynamicIslandIndex.html', 3000);
  const vite = alreadyServing ? null : launch(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), '--config', 'vite.config.ts', '--host', '127.0.0.1'], {}, root);
  const viteReady = alreadyServing || await waitHttp('http://127.0.0.1:1420/html/DynamicIslandIndex.html', 120000);
  record('ENV', 'vite dev server 就绪', viteReady ? 'PASS' : 'BLOCK', { viteReady, reused: alreadyServing, stderrTail: stderr.slice(-300) });
  if (!viteReady) throw new Error('vite 未就绪');

  const app = launch(resolve(root, 'src-tauri/target/debug/eisland.exe'), [], {
    EISLAND_DATA_DIR: storeDir,
    EISLAND_WEBVIEW_DATA_DIR: webviewDir,
    EISLAND_WEBVIEW_DEBUG_ARGS: `--remote-debugging-port=${PORT}`,
  }, root);

  let browser;
  try {
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      if (app.exitCode !== null) break;
      try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 1000 }); break; } catch { /* 等待冷启动 */ }
      await delay(250);
    }
    if (!browser) throw new Error(`CDP 连接失败 exit=${app.exitCode} stderr=${stderr.slice(-800)}`);

    await delay(1500);
    const pages = browser.contexts().flatMap((context) => context.pages());
    const labeled = [];
    for (const page of pages) {
      try {
        const label = await page.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label);
        labeled.push({ page, label });
      } catch { /* 页面未就绪 */ }
    }
    record('ENV', '窗口清单', labeled.length ? 'PASS' : 'BLOCK', { labels: labeled.map((item) => item.label) });

    const main = labeled.find((item) => item.label === 'main')?.page;
    if (!main) throw new Error('缺少 main 窗口');
    for (const item of labeled) {
      item.page.on('pageerror', (error) => pageErrors.push(`${item.label}: ${error.message}`));
    }
    await main.waitForFunction(() => Boolean(window.api), null, { timeout: 30000 });

    const raw = (page, channel, args) => page.evaluate(
      ({ channel: c, args: a }) => window.__TAURI__.core.invoke('desktop_ipc', { channel: c, args: a }),
      { channel, args },
    );
    /** 发送并捕获结果，不抛异常。 */
    const probe = async (page, channel, args) => {
      try { return { ok: true, value: await raw(page, channel, args) }; } catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
    };

    // ---------- 基线 ----------
    const base = await probe(main, 'debug:windows', []);
    record('BASE', 'debug:windows 基线', base.ok ? 'PASS' : 'FAIL', { ok: base.ok, error: base.error?.slice(0, 200) });

    // ---------- A1 窗口白名单 ----------
    const sensitive = [
      ['agent:local-tool:execute', [{ tool: 'file.list', arguments: { path: '.' } }]],
      ['store:write', ['audit-probe', 'value']],
      ['system:screenshot', []],
      ['window:get-bounds', []],
      ['island:scale:set', [100]],
    ];
    for (const item of labeled) {
      if (item.label === 'main') continue;
      for (const [channel, args] of sensitive) {
        const outcome = await probe(item.page, channel, args);
        const rejected = !outcome.ok && /restrict|denied|not allowed|unknown window|forbidden|permission/i.test(outcome.error ?? '');
        record('A1', `非主窗口 ${item.label} -> ${channel}`, rejected ? 'PASS' : 'FAIL',
          { ok: outcome.ok, error: outcome.error?.slice(0, 180), value: typeof outcome.value === 'string' ? outcome.value.slice(0, 80) : outcome.value });
      }
    }

    // ---------- A2 channel 变形 ----------
    const channelVariants = [
      'window:collapse', 'WINDOW:COLLAPSE', 'Window:Collapse',
      'window:collapseX', 'window:collapse ', ' window:collapse',
      'window:collapse/../debug:windows', 'a/../window:collapse',
      'window:collapse\u0000', 'debug:windows\u0000extra',
      'unknown:channel', '', '   ',
      `window:collapse${'A'.repeat(4096)}`,
      'agent:local-tool:execute:extra',
      'system:screenshot:region:start',
    ];
    for (const channel of channelVariants) {
      const outcome = await probe(main, channel, []);
      record('A2', `channel 变形 ${JSON.stringify(channel).slice(0, 60)}`, outcome.ok ? 'FAIL' : 'PASS',
        { ok: outcome.ok, error: outcome.error?.slice(0, 200) });
    }

    // ---------- A3 畸形 args ----------
    const deep = (depth) => { let node = { leaf: 1 }; for (let i = 0; i < depth; i += 1) node = { child: node }; return node; };
    const argCases = [
      ['store:write', []],
      ['store:write', [null]],
      ['store:write', ['k']],
      ['store:write', ['k', null]],
      ['store:write', ['k', { nested: true }]],
      ['store:write', [123, 456]],
      ['store:write', ['../escape', 'v']],
      ['store:write', ['../../escape', 'v']],
      ['store:write', ['C:\\Windows\\System32\\audit', 'v']],
      ['store:write', ['\\\\?\\C:\\audit', 'v']],
      ['store:write', [`k${'x'.repeat(5000)}`, 'v']],
      ['store:read', [null]],
      ['store:read', [{}]],
      ['island:scale:set', []],
      ['island:scale:set', [null]],
      ['island:scale:set', ['abc']],
      ['island:scale:set', [Number.MAX_SAFE_INTEGER]],
      ['island:scale:set', [-1]],
      ['island:scale:set', [0]],
      ['island:scale:set', [Number.NaN]],
      ['island:scale:set', [Infinity]],
      ['island:shape-mode:set', [{}]],
      ['island:shape-mode:set', ['notch\'']],
      ['window:transition:begin', []],
      ['window:transition:begin', [null]],
      ['window:transition:begin', ['abc']],
      ['window:transition:begin', [-1]],
      ['window:transition:complete', [999999]],
      ['agent:local-tool:execute', [{}]],
      ['agent:local-tool:execute', [null]],
      ['agent:local-tool:execute', [{ tool: 'file.list' }]],
      ['agent:local-tool:execute', [{ tool: '../../etc/passwd', arguments: {} }]],
      ['agent:local-tool:execute', [{ tool: 'file.read', arguments: { path: 'C:\\Windows\\win.ini' } }]],
      ['agent:local-tool:execute', [{ tool: 'file.list', arguments: { path: '..\\..\\..\\..' } }]],
      ['net:fetch', [{}]],
      ['net:fetch', [{ url: 'file:///C:/Windows/win.ini' }]],
      ['net:fetch', [{ url: 'http://169.254.169.254/latest/meta-data/' }]],
      ['net:fetch', [{ url: 'http://127.0.0.1:9224/json' }]],
      ['system:screenshot', [{ x: -99999, y: -99999, width: 99999, height: 99999 }]],
      ['agent-usage:snapshot:get', [deep(600)]],
      ['agent-usage:snapshot:get', [{ payload: 'x'.repeat(2_000_000) }]],
      ['store:write', [{ __proto__: { polluted: true }, constructor: { prototype: { polluted: true } } }, 'v']],
      ['store:write', [['a', 'b'], 'v']],
      ['store:write', [true, false]],
    ];
    for (const [channel, args] of argCases) {
      const outcome = await probe(main, channel, args);
      const crashed = /panic|panicked|thread .* panicked|abort/i.test(outcome.error ?? '');
      record('A3', `畸形 args ${channel} ${JSON.stringify(args).slice(0, 50)}`,
        crashed ? 'FAIL' : 'PASS',
        { ok: outcome.ok, crashed, error: outcome.error?.slice(0, 220), value: typeof outcome.value === 'string' ? outcome.value.slice(0, 90) : (outcome.value && typeof outcome.value === 'object' ? 'object' : outcome.value) });
    }

    // ---------- A4 存储逃逸确认 ----------
    const escapeProbe = await probe(main, 'store:read', ['../escape']);
    record('A4', '存储 key 穿越读取 ../escape', escapeProbe.ok && escapeProbe.value !== null ? 'FAIL' : 'PASS',
      { ok: escapeProbe.ok, value: escapeProbe.value, error: escapeProbe.error?.slice(0, 160) });

    // ---------- A5 事件风暴 ----------
    const before = await main.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : 0);
    const burst = 400;
    const started = Date.now();
    const outcomes = await main.evaluate(async (count) => {
      const tally = { ok: 0, err: 0, sample: '' };
      for (let i = 0; i < count; i += 1) {
        try { await window.__TAURI__.core.invoke('desktop_ipc', { channel: 'window:get-bounds', args: [] }); tally.ok += 1; }
        catch (error) { tally.err += 1; if (!tally.sample) tally.sample = String(error?.message ?? error).slice(0, 120); }
      }
      return tally;
    }, burst);
    const elapsed = Date.now() - started;
    await delay(600);
    const after = await main.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : 0);
    record('A5', `事件风暴 ${burst} 次连续 invoke`, outcomes.err === 0 ? 'PASS' : 'WARN',
      { ok: outcomes.ok, err: outcomes.err, elapsedMs: elapsed, perCallMs: +(elapsed / burst).toFixed(2), heapBeforeMB: +(before / 1048576).toFixed(1), heapAfterMB: +(after / 1048576).toFixed(1), sample: outcomes.sample });

    // ---------- A6 形变令牌 ----------
    const seq = [
      ['window:expand-full', [], '展开'],
      ['window:transition:begin', [7001], 'begin(7001)'],
      ['window:collapse', [1000], 'collapse(应保持 860)'],
    ];
    for (const [channel, args, note] of seq) await probe(main, channel, args);
    const held = await probe(main, 'window:get-bounds', []);
    record('A6', '形变中收缩应等待动画', held.ok && held.value?.width === 860 ? 'PASS' : 'FAIL', { note: 'begin 后 collapse', width: held.value?.width, height: held.value?.height });
    const stale = await probe(main, 'window:transition:complete', [7000]);
    const afterStale = await probe(main, 'window:get-bounds', []);
    record('A6', '过期令牌应被忽略', afterStale.ok && afterStale.value?.width === 860 ? 'PASS' : 'FAIL', { staleResult: stale.error?.slice(0, 80) ?? stale.value, width: afterStale.value?.width });
    await probe(main, 'window:transition:complete', [7001]);
    const settled = await probe(main, 'window:get-bounds', []);
    record('A6', '正确令牌后应收缩', settled.ok && settled.value?.width === 260 ? 'PASS' : 'FAIL', { width: settled.value?.width });

    // ---------- A7 形变令牌泄漏 ----------
    await probe(main, 'window:expand-full', []);
    await probe(main, 'window:transition:begin', [8001]);
    await probe(main, 'window:transition:begin', [8002]);
    await probe(main, 'window:transition:begin', [8003]);
    const leaked = await probe(main, 'window:get-bounds', []);
    record('A7', '连续 begin 不 complete 是否残留并集尺寸', leaked.ok && leaked.value?.width > 260 ? 'WARN' : 'PASS',
      { width: leaked.value?.width, height: leaked.value?.height, note: '未 complete 时窗口应停在并集尺寸；若后续无人 complete 将永久残留' });
    await probe(main, 'window:transition:complete', [8003]);

    // ---------- A8 页面错误 ----------
    record('A8', '渲染进程未捕获异常', pageErrors.length === 0 ? 'PASS' : 'FAIL', { count: pageErrors.length, sample: pageErrors.slice(0, 5) });

    // ---------- A9 进程存活 ----------
    record('A9', '测试后进程仍存活', app.exitCode === null ? 'PASS' : 'FAIL', { exitCode: app.exitCode, stderrTail: stderr.slice(-400) });
  } catch (error) {
    record('ENV', 'E2E 主体异常', 'BLOCK', { message: String(error?.message ?? error).slice(0, 500), stderrTail: stderr.slice(-600) });
  } finally {
    try { if (browser) await browser.close(); } catch { /* 忽略 */ }
    try { app.kill(); } catch { /* 忽略 */ }
    try { if (vite) vite.kill(); } catch { /* 忽略 */ }
    await delay(800);
    writeFileSync(resolve(root, 'test-reports/logs/ipc-e2e-results.json'), JSON.stringify({ results, pageErrors }, null, 2));
    const tally = results.reduce((acc, item) => { acc[item.verdict] = (acc[item.verdict] ?? 0) + 1; return acc; }, {});
    process.stdout.write(`\n=== 汇总 ${JSON.stringify(tally)} ===\n`);
    try { rmSync(workDir, { recursive: true, force: true }); } catch { /* 保留现场 */ }
  }
}

main().catch((error) => { process.stdout.write(`FATAL ${String(error?.stack ?? error)}\n`); process.exitCode = 1; });
