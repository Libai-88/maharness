#!/usr/bin/env node
/**
 * scripts/build-shiki-langs.mjs —— 把 Shiki 语法定义预生成为按需拉取的 JSON 数据资产。
 *
 * 语法定义是数据而不是应用代码：每个语言模块只导出自身语法（`regs`）与直接依赖的
 * 语言模块文件（`deps`），运行时按图递归加载；避免把 ~270KB gzip 的语法代码计入
 * JS chunk，同时不重复序列化嵌套语言（否则 Ruby 等语法会被放大数倍）。
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'shiki-langs');
const LANG_DIST = resolve(ROOT, 'node_modules', '@shikijs', 'langs', 'dist');
const ROOTS = [
  'typescript',
  'tsx',
  'javascript',
  'jsx',
  'json',
  'css',
  'html',
  'markdown',
  'python',
  'bash',
  'shellscript',
  'yaml',
  'sql',
  'diff',
  'go',
  'rust',
  'java',
  'c',
  'cpp',
  'csharp',
  'php',
  'ruby',
  'swift',
  'kotlin',
  'docker',
  'xml',
  'toml',
  'ini',
  'powershell',
];

const loadModule = (id) => import(pathToFileURL(join(LANG_DIST, `${id}.mjs`)).href);
const seen = new Map();
const queue = [...ROOTS];
while (queue.length) {
  const id = queue.shift();
  if (seen.has(id)) continue;
  const source = readFileSync(join(LANG_DIST, `${id}.mjs`), 'utf8');
  const deps = [...source.matchAll(/import\s+\w+\s+from\s+'\.\/([^']+)\.mjs'/g)].map((match) => match[1]);
  const mod = await loadModule(id);
  seen.set(id, { deps, mod });
  for (const dep of deps) if (!seen.has(dep)) queue.push(dep);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let totalBytes = 0;
for (const [id, { deps, mod }] of seen) {
  const depObjects = new Set();
  for (const dep of deps) {
    const depMod = await loadModule(dep);
    for (const item of depMod.default ?? []) depObjects.add(item);
  }
  const regs = (mod.default ?? []).filter((item) => !depObjects.has(item));
  const json = JSON.stringify({ deps, regs });
  writeFileSync(join(OUT, `${id}.json`), json);
  totalBytes += Buffer.byteLength(json);
}
console.log(`[shiki-langs] ${seen.size} 个语法 JSON 就绪，共 ${(totalBytes / 1024).toFixed(0)}KB -> ${OUT}`);
