#!/usr/bin/env node
/**
 * scripts/run-tests.mjs —— 单测入口（枚举测试文件后交给 node:test）
 *
 * 为什么不直接把 glob 交给 node --test（缺陷 B14）：
 * 插件内容快照已统一落盘到数据目录 `<dataDir>/plugin-snapshots/<name>@<hash>`（kernel/plugin-snapshot.ts），
 * 源码树不再产生 `name@hash` 副本；此处仍跳过 `data` 等目录，只测真实源码树，保证用例数稳定可复现。
 */
import { readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIR = new Set(['node_modules', 'dist', 'coverage', 'data']);

/** 递归收集 *.spec.ts；跳过依赖、构建产物与数据目录 */
function collectTestFiles(dir, out = []) {
  if (!existsSync(dir) || dir === join(ROOT, 'evals', 'reports')) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIR.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectTestFiles(full, out);
    else if (/\.spec\.ts$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** 测试根：内核 / server / 内置插件 / 现场插件 / 评测 / SDK（ui 的 e2e 走 npm run e2e，不在此列） */
const roots = ['kernel', 'server', 'core', 'plugins', 'evals', 'sdk'].map((r) => join(ROOT, r));

const files = [];
for (const r of roots) collectTestFiles(r, files);
files.sort();

if (files.length === 0) {
  console.error('[test] 未找到任何 *.spec.ts');
  process.exit(1);
}

console.log(`[test] ${files.length} 个测试文件（仅真实源码树）`);
const requested = Math.trunc(Number(process.env.TEST_CONCURRENCY) || 4);
const concurrency = Math.max(1, Math.min(8, requested));
const coverage = process.argv.includes('--coverage') ? ['--experimental-test-coverage'] : [];
console.log(`[test] test-concurrency=${concurrency}${coverage.length ? ' coverage=on' : ''}`);
// 每个测试 120s 超时、整轮 15min 硬超时：避免单个死等 Promise 把全量测试永久挂起且无退出码。
const res = spawnSync(
  process.execPath,
  ['--import', 'tsx', '--test', '--test-timeout=120000', ...coverage, `--test-concurrency=${concurrency}`, ...files],
  {
    stdio: 'inherit',
    cwd: ROOT,
    timeout: 15 * 60 * 1000,
  },
);
process.exit(res.status ?? 1);
