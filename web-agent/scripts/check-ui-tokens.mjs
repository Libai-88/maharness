#!/usr/bin/env node
/**
 * scripts/check-ui-tokens.mjs —— 设计令牌纪律门禁（P1 艺术设计真源收口）。
 *
 * 规则：
 *  1. ui/src 的 TS/TSX 里禁止裸任意值阴影 `shadow-[...]` 与任意像素圆角 `rounded-[<n>px]`；
 *     统一走 index.css 的语义令牌（shadow-2xs/float/starter/sticker、rounded-card/panel/...）。
 *  2. 界面样式与组件里禁止 purple/violet 色系关键字。
 * 纯文本扫描，零依赖；命中即失败并给出文件与行号。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const UI_SRC = join(ROOT, 'ui', 'src');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'generated']);

function collect(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry) || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      collect(full, out);
      continue;
    }
    if (/\.(tsx?|css)$/.test(entry) && !/\.(spec|test)\.(tsx?)$/.test(entry)) out.push(full);
  }
  return out;
}

const RULES = [
  { name: '任意值阴影 shadow-[...]', re: /\bshadow-\[/, only: /\.(tsx?)$/ },
  { name: '任意像素圆角 rounded-[Npx]', re: /\brounded-\[\d+(?:\.\d+)?(?:px|rem)\]/, only: /\.(tsx?)$/ },
  { name: '禁用紫色系（purple/violet）', re: /\b(purple|violet)\b/i, only: /\.(tsx?|css)$/ },
];

const violations = [];
for (const file of collect(UI_SRC)) {
  const lines = readFileSync(file, 'utf8').split('\n');
  for (const rule of RULES) {
    if (rule.only && !rule.only.test(file)) continue;
    lines.forEach((line, index) => {
      if (rule.re.test(line))
        violations.push(`${relative(ROOT, file).replaceAll('\\', '/')}:${index + 1} ${rule.name} -> ${line.trim().slice(0, 120)}`);
    });
  }
}

if (violations.length) {
  console.error(`UI 设计令牌门禁失败：${violations.length} 处违规`);
  for (const violation of violations.slice(0, 40)) console.error(`  ${violation}`);
  process.exit(1);
}
console.log('UI 设计令牌门禁通过：无裸阴影/任意像素圆角/紫色系用法。');
