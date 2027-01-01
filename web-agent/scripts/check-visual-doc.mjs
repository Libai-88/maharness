#!/usr/bin/env node
/**
 * scripts/check-visual-doc.mjs —— UI-VISUAL-LANGUAGE.md 事实校验（F7 文档事实盲区收口）。
 *
 * 把「视觉规范」里最容易漂移的事实与代码互校：
 *  · --radius 数值与 index.css 一致；
 *  · 模块主题文件清单与磁盘上的 *-theme.css 完全一致；
 *  · 文档里提到的 --token 在样式源里真实存在、提到的路径真实存在；
 *  · 已清理的历史漂移事实不得回流（--glass-bg / --ambient / --purple / 0.875rem / 旧测试总数）。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DOC_PATH = join(ROOT, 'docs', 'UI-VISUAL-LANGUAGE.md');
const INDEX_CSS = join(ROOT, 'ui', 'src', 'index.css');
const doc = readFileSync(DOC_PATH, 'utf8');
const indexCss = readFileSync(INDEX_CSS, 'utf8');
const facts = [];

function fail(message) {
  console.error(`视觉规范事实校验失败：${message}`);
  process.exit(1);
}

// 1) --radius 数值
const radiusMatch = /(^|\n)\s*--radius:\s*([^;]+);/.exec(indexCss);
if (!radiusMatch) fail('index.css 未定义 --radius');
const radius = radiusMatch[2].trim();
if (!doc.includes(`\`--radius\` = \`${radius}\``)) fail(`文档中的 --radius 数值不是 index.css 当前值 ${radius}`);
facts.push(`--radius = ${radius}`);

// 2) 模块主题文件清单
function collectThemeCss(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collectThemeCss(full, out);
    else if (entry.endsWith('-theme.css')) out.push(basename(full));
  }
  return out;
}
const actualThemes = collectThemeCss(join(ROOT, 'ui', 'src')).sort();
const docThemes = [...new Set(doc.match(/[\w-]+-theme\.css/g) ?? [])].sort();
const missingInDoc = actualThemes.filter((name) => !docThemes.includes(name));
const phantomInDoc = docThemes.filter((name) => !actualThemes.includes(name));
if (missingInDoc.length) fail(`文档漏列模块主题文件: ${missingInDoc.join(', ')}`);
if (phantomInDoc.length) fail(`文档列出不存在的模块主题文件: ${phantomInDoc.join(', ')}`);
facts.push(`模块主题文件 ${actualThemes.length} 个`);

// 3) 文档提到的 --token 必须真实存在（index.css 或任一模块主题）
const allThemeCss = collectThemeCss(join(ROOT, 'ui', 'src')).map((name) => {
  let found = '';
  (function walk(dir) {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'dist' || found) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry === name) found = readFileSync(full, 'utf8');
    }
  })(join(ROOT, 'ui', 'src'));
  return found;
});
const tokenSources = [indexCss, ...allThemeCss].join('\n');
const docTokens = [...new Set([...doc.matchAll(/`(--[a-z0-9-]+)/g)].map((match) => match[1]))];
const phantomTokens = docTokens.filter((token) => !new RegExp(`${token}\\s*:`).test(tokenSources));
if (phantomTokens.length) fail(`文档引用了样式源中不存在的令牌: ${phantomTokens.join(', ')}`);
facts.push(`${docTokens.length} 个令牌均存在`);

// 4) 文档提到的关键路径真实存在
const paths = [
  'ui/src/index.css',
  'ui/src/components/ui/empty.tsx',
  'ui/src/components/trace/TracePanel.tsx',
  'ui/e2e/visual-layout.spec.ts',
  'ui/src/motion/tokens.ts',
];
for (const rel of paths) {
  if (!doc.includes(rel)) fail(`文档未引用关键路径 ${rel}`);
  if (!existsSync(join(ROOT, rel))) fail(`文档引用的路径不存在: ${rel}`);
}
facts.push(`${paths.length} 条关键路径存在`);

// 5) 已清理的历史漂移事实不得回流
const staleFacts = ['--glass-bg', '--ambient', '--purple', '0.875rem', '1,529', '125 项'];
const reflow = staleFacts.filter((fact) => doc.includes(fact));
if (reflow.length) fail(`文档重新出现已清理的漂移事实: ${reflow.join(', ')}`);
facts.push('无历史漂移事实回流');

console.log(`视觉规范事实校验通过：${facts.join('；')}（${relative(ROOT, DOC_PATH).replaceAll('\\', '/')}）。`);
