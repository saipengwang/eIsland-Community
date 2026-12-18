/*
 * 诊断脚本：通过 vite dev server 请求所有 CSS/SCSS 文件，揪出转换失败（500）的文件。
 * 用法：node test-reports/scripts/diag-css-500-scan.mjs [port]
 */
import { readdirSync, statSync } from 'node:fs';
import { relative, join, sep } from 'node:path';

const root = process.cwd();
const port = process.argv[2] ?? '1420';
const roots = ['src/renderer', 'web'];
const skip = new Set(['node_modules', 'dist', 'out', 'build', 'coverage', '.temp', '.cache', '.git', 'target']);

const walk = (dir, out) => {
  for (const entry of readdirSync(dir)) {
    if (skip.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(css|scss)$/u.test(entry)) out.push(full);
  }
  return out;
};

const files = roots.flatMap((r) => walk(join(root, r), []));
console.log(`扫描 ${files.length} 个样式文件...`);
const bad = [];
for (const file of files) {
  const rel = relative(root, file).replaceAll(sep, '/');
  // vite root=src/renderer：src/renderer 下的文件用其相对路径，web/ 下的无法经该 root 提供（跳过，另行构建校验）
  if (!rel.startsWith('src/renderer/')) continue;
  const url = `http://127.0.0.1:${port}/${rel.slice('src/renderer/'.length)}`;
  try {
    const res = await fetch(url);
    if (res.status !== 200) {
      const body = await res.text();
      const m = body.match(/"message":"([^"]{0,160})/u);
      bad.push({ rel, status: res.status, msg: m ? m[1] : body.slice(0, 120) });
    }
  } catch (e) {
    bad.push({ rel, status: 'ERR', msg: String(e).slice(0, 120) });
  }
}
console.log(`\n失败 ${bad.length} 个：`);
bad.forEach((b) => console.log(`  [${b.status}] ${b.rel}\n      ${b.msg}`));
if (bad.length === 0) console.log('全部 200 OK');
