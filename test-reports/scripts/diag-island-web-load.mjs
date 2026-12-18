/*
 * 诊断脚本：浏览器加载灵动岛页面（桩 __TAURI__），抓模块加载/React 渲染错误。
 * 零干扰：不启动/不关闭 eisland.exe，仅访问本地 vite。
 */
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const outDir = resolve(import.meta.dirname, '..', 'diag-runtime');
const target = 'http://127.0.0.1:1420/html/DynamicIslandIndex.html';

const browser = await chromium.launch({ channel: 'msedge' });
const context = await browser.newContext({ viewport: { width: 860, height: 42 } });
await context.addInitScript(() => {
  const noop = () => Promise.resolve(() => {});
  const stub = {
    core: { invoke: () => Promise.resolve(null) },
    event: { listen: noop, emit: () => Promise.resolve(), once: noop },
  };
  Object.defineProperty(window, '__TAURI__', { value: stub, configurable: true });
});

const page = await context.newPage();
const logs = [];
page.on('console', (msg) => logs.push(`[console.${msg.type()}] ${msg.text()}`));
page.on('pageerror', (err) => logs.push(`[pageerror] ${err.stack || err.message}`));
page.on('requestfailed', (req) => logs.push(`[requestfailed] ${req.url()} :: ${req.failure()?.errorText}`));
page.on('response', (res) => { if (res.status() >= 400) logs.push(`[response ${res.status()}] ${res.url()}`); });

await page.goto(target, { waitUntil: 'networkidle', timeout: 30000 }).catch((e) => logs.push(`[goto] ${e.message}`));
await page.waitForTimeout(6000);

const state = await page.evaluate(() => {
  const root = document.querySelector('#root');
  return {
    readyState: document.readyState,
    htmlOpacity: getComputedStyle(document.documentElement).opacity,
    rootChildCount: root ? root.childElementCount : -1,
    rootHtml: root ? root.innerHTML.slice(0, 800) : null,
    hasApi: !!window.api,
    hasDesktop: !!window.desktop,
    bodyChildren: document.body.childElementCount,
  };
}).catch((e) => ({ evalError: String(e) }));

console.log('=== 页面状态 ===');
console.log(JSON.stringify(state, null, 2));
console.log('\n=== console/pageerror/requestfailed ===');
logs.forEach((line) => console.log(line));
await page.screenshot({ path: resolve(outDir, 'web-load.png') }).catch(() => {});
console.log(`\n截图: ${resolve(outDir, 'web-load.png')}`);
await browser.close();
