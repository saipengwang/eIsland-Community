/*
 * 诊断脚本：灵动岛窗口空白/不可见问题
 * 用途：以隔离数据目录（复制真实 store 快照）启动 eisland.exe，CDP 抓取主窗口 console/pageerror/DOM 状态。
 * 约束：不触碰真实用户 store；结束关闭自身启动的进程。
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workDir = resolve(root, 'test-reports/diag-runtime');
const storeDir = resolve(workDir, 'store');
const webviewDir = resolve(workDir, 'webview');
const realStore = resolve(process.env.APPDATA, 'eIsland/eIsland_store');
const PORT = 9225;
let stderr = '';

function launch(cmd, args, env, cwd) {
  const child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, ...env } });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  return child;
}

async function waitHttp(url, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.ok) return true; } catch { /* retry */ }
    await delay(250);
  }
  return false;
}

async function main() {
  // 隔离 store：复制用户真实快照（只读源）
  mkdirSync(storeDir, { recursive: true });
  mkdirSync(webviewDir, { recursive: true });
  if (existsSync(realStore)) {
    for (const f of readdirSync(realStore)) {
      try { cpSync(resolve(realStore, f), resolve(storeDir, f)); } catch { /* 跳过占用文件 */ }
    }
  }
  console.log(`store 快照复制: ${readdirSync(storeDir).length} 个文件`);

  const alreadyServing = await waitHttp('http://127.0.0.1:1420/html/DynamicIslandIndex.html', 2000);
  const vite = alreadyServing ? null : launch(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), '--config', 'vite.config.ts', '--host', '127.0.0.1'], {}, root);
  const viteReady = alreadyServing || await waitHttp('http://127.0.0.1:1420/html/DynamicIslandIndex.html', 120000);
  console.log(`vite ready=${viteReady} reused=${alreadyServing}`);
  if (!viteReady) throw new Error('vite 未就绪');

  const app = launch(resolve(root, 'src-tauri/target/debug/eisland.exe'), [], {
    EISLAND_DATA_DIR: storeDir,
    EISLAND_WEBVIEW_DATA_DIR: webviewDir,
    EISLAND_WEBVIEW_DEBUG_ARGS: `--remote-debugging-port=${PORT}`,
  }, root);

  let browser;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (app.exitCode !== null) break;
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 1000 }); break; } catch { /* wait */ }
    await delay(250);
  }
  if (!browser) { console.log(`CDP 失败 exit=${app.exitCode}\nSTDERR:\n${stderr.slice(-1500)}`); app.kill(); if (vite) vite.kill(); return; }

  await delay(6000); // 等 splash 结束 + 主窗显示
  const pages = browser.contexts().flatMap((c) => c.pages());
  console.log(`\n=== 页面列表 (${pages.length}) ===`);
  for (const page of pages) {
    console.log(`  ${page.url()}`);
  }

  for (const page of pages) {
    const url = page.url();
    if (!url.includes('DynamicIslandIndex')) continue;
    console.log('\n=== 主岛页面诊断 ===');
    // 挂 console 捕获已经太迟（启动错误已发生），改查持久化信号：
    const state = await page.evaluate(() => {
      const root = document.querySelector('#root');
      const cs = getComputedStyle(document.documentElement);
      return {
        url: location.href,
        readyState: document.readyState,
        htmlOpacity: cs.opacity,
        htmlTransition: cs.transition,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        rootExists: !!root,
        rootChildCount: root ? root.childElementCount : -1,
        rootHtml: root ? root.innerHTML.slice(0, 600) : null,
        hasApi: !!window.api,
        hasDesktop: !!window.desktop,
      };
    }).catch((e) => ({ evalError: String(e) }));
    console.log(JSON.stringify(state, null, 2));
    // 页面截图（窗口内容）
    await page.screenshot({ path: resolve(workDir, 'main-page.png'), clip: { x: 0, y: 0, width: 860, height: 42 } }).catch((e) => console.log('screenshot err', e.message));
    console.log(`截图: ${resolve(workDir, 'main-page.png')}`);
  }

  console.log(`\n=== STDERR 尾部 ===\n${stderr.slice(-1200)}`);
  writeFileSync(resolve(workDir, 'state.json'), JSON.stringify({ stderr: stderr.slice(-3000) }, null, 2));

  await browser.close();
  app.kill();
  if (vite) vite.kill();
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
