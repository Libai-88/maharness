#!/usr/bin/env node
/**
 * 前端包体预算门禁（只降不升）。
 *
 * 读取 ui/dist 构建产物，用 node:zlib 计算真实 gzip 体积，校验：
 * 1) 单 JS chunk gzip 上限；2) 入口 HTML 直接引用的 JS 合计 gzip；3) 全部 JS chunk 合计 gzip。
 * 跨平台无新依赖；预算保存在 web-agent/bundle-budget.json。
 *
 * 用法：
 *   node scripts/check-bundle-budget.mjs            # 校验（CI 用）
 *   node scripts/check-bundle-budget.mjs --update   # 按当前实测收紧/生成预算（绝不放宽）
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST = resolve(ROOT, 'ui/dist');
const BUDGET_PATH = resolve(ROOT, 'bundle-budget.json');
const INDEX_HTML = join(DIST, 'index.html');
const ENTRY_HTML = ['index.html'];
const TOLERANCE = 1.12;
const KEYS = ['maxChunkGzipBytes', 'entryGzipBytes', 'totalGzipBytes'];

function fail(message) {
  console.error(`包体预算门禁失败：${message}`);
  process.exit(1);
}

function walkJs(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) walkJs(full, out);
    else if (/\.js$/.test(entry)) out.push(full);
  }
  return out;
}

function gzipOf(file) {
  return gzipSync(readFileSync(file), { level: 9 }).length;
}

function entryAssets() {
  const html = readFileSync(INDEX_HTML, 'utf8');
  const names = new Set();
  for (const match of html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)) names.add(match[1]);
  if (!names.size) fail('index.html 中未找到任何 /assets/*.js 引用');
  return [...names];
}

function measure() {
  if (!existsSync(INDEX_HTML)) fail('未找到 ui/dist/index.html，请先运行 npm run build');
  const chunks = walkJs(join(DIST, 'assets')).map((file) => ({
    name: relative(join(DIST, 'assets'), file).replaceAll('\\', '/'),
    raw: statSync(file).size,
    gzip: gzipOf(file),
  }));
  if (!chunks.length) fail('ui/dist/assets 下没有 JS chunk');
  const byPath = new Map(chunks.map((chunk) => [`assets/${chunk.name}`, chunk]));
  const entry = [];
  for (const htmlName of ENTRY_HTML) {
    const assets = htmlName === 'index.html' ? entryAssets() : [];
    for (const asset of assets) {
      const chunk = byPath.get(asset);
      if (!chunk) fail(`${htmlName} 引用的 ${asset} 不在构建产物中`);
      if (!entry.includes(chunk)) entry.push(chunk);
    }
  }
  const maxChunk = chunks.reduce((max, chunk) => (chunk.gzip > max.gzip ? chunk : max), chunks[0]);
  return {
    chunks,
    entry,
    maxChunk,
    entryGzip: entry.reduce((sum, chunk) => sum + chunk.gzip, 0),
    totalGzip: chunks.reduce((sum, chunk) => sum + chunk.gzip, 0),
    totalRaw: chunks.reduce((sum, chunk) => sum + chunk.raw, 0),
  };
}

function measuredValues(result) {
  return {
    maxChunkGzipBytes: result.maxChunk.gzip,
    entryGzipBytes: result.entryGzip,
    totalGzipBytes: result.totalGzip,
  };
}

function readBudget() {
  if (!existsSync(BUDGET_PATH)) return null;
  try {
    return JSON.parse(readFileSync(BUDGET_PATH, 'utf8'));
  } catch (error) {
    fail(`无法解析 ${BUDGET_PATH}：${error instanceof Error ? error.message : String(error)}`);
  }
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

function updateBudget() {
  const result = measure();
  const current = measuredValues(result);
  const previous = readBudget();
  const next = {
    schemaVersion: 1,
    note: 'UI 构建产物 gzip 预算，只降不升；--update 只收紧不放宽',
    tolerance: TOLERANCE,
    measured: current,
    ...Object.fromEntries(KEYS.map((key) => [key, previous ? current[key] : Math.ceil(current[key] * TOLERANCE)])),
  };
  if (previous) {
    for (const key of KEYS) {
      const proposed = Math.ceil(current[key] * TOLERANCE);
      next[key] = previous ? Math.min(previous[key], proposed) : proposed;
      if (previous && next[key] > previous[key]) fail(`${key} 试图放宽预算（${previous[key]} → ${next[key]}）`);
    }
  }
  writeFileSync(BUDGET_PATH, `${JSON.stringify(next, null, 2)}\n`);
  console.log('已更新前端包体预算（只降不升）：');
  for (const key of KEYS) console.log(`  ${key}: ${formatKb(next[key])}（实测 ${formatKb(current[key])}）`);
}

function validate() {
  const budget = readBudget();
  if (!budget) fail('缺少 bundle-budget.json，请先运行 node scripts/check-bundle-budget.mjs --update');
  for (const key of KEYS) {
    if (typeof budget[key] !== 'number' || !Number.isFinite(budget[key]) || budget[key] <= 0) fail(`bundle-budget.json 缺少有效的 ${key}`);
  }
  const result = measure();
  const current = measuredValues(result);
  const rows = [
    ['maxChunkGzipBytes', `最大 chunk ${result.maxChunk.name}`, current.maxChunkGzipBytes],
    ['entryGzipBytes', `入口 ${result.entry.length} 个 chunk 合计`, current.entryGzipBytes],
    ['totalGzipBytes', `全部 ${result.chunks.length} 个 JS chunk 合计`, current.totalGzipBytes],
  ];
  const exceeded = [];
  console.log('前端包体预算检查（gzip）：');
  for (const [key, label, actual] of rows) {
    const budgetBytes = budget[key];
    const ratio = (actual / budgetBytes) * 100;
    console.log(`  ${label}: ${formatKb(actual)} / ${formatKb(budgetBytes)} (${ratio.toFixed(1)}%)`);
    if (actual > budgetBytes) exceeded.push(`${label} 超出 ${formatKb(actual - budgetBytes)}`);
  }
  console.log(`  原始体积合计：${formatKb(result.totalRaw)}`);
  console.log(`  入口 chunk：${result.entry.map((chunk) => `${chunk.name}(${formatKb(chunk.gzip)})`).join(', ')}`);
  if (exceeded.length) fail(`\n  - ${exceeded.join('\n  - ')}\n请优化体积，或确认预算后仅向下收紧基线。`);
  console.log('包体预算门禁通过。');
}

if (process.argv.includes('--update')) updateBudget();
else validate();
