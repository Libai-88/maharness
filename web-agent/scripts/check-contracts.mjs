#!/usr/bin/env node
/**
 * 契约单一来源门禁（ADR 0009）。
 *
 * 单一来源是 `contracts/*.ts`（纯类型 + 常量，自身不 import 任何运行时模块）。
 * `ui/src/generated/*.ts` 是逐字生成物，只读不手改：两者不一致即失败，
 * 因此"前端类型和后端类型各不相同步"从人的记忆问题变成编译期/CI 问题。
 *
 * 用法：
 *   node scripts/check-contracts.mjs          # 校验（CI 用）
 *   node scripts/check-contracts.mjs --write  # 重新生成
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const write = args.includes('--write');

/** 每一份线上契约：源文件 → 前端逐字副本。 */
const CONTRACTS = [
  { name: 'API', source: 'contracts/api.ts', target: 'ui/src/generated/contracts.ts' },
  { name: 'UI', source: 'contracts/ui.ts', target: 'ui/src/generated/ui.ts' },
];

const bannerFor = (source) => `// 生成物，请勿手改。源：${source}（node scripts/check-contracts.mjs --write）\n\n`;

let failed = false;

for (const contract of CONTRACTS) {
  const sourcePath = resolve(ROOT, contract.source);
  const targetPath = resolve(ROOT, contract.target);
  const label = `${contract.source} → ${contract.target}`;

  if (!existsSync(sourcePath)) {
    console.log(`${contract.name} 契约源 ${contract.source} 尚未建立：跳过（不阻断）。`);
    continue;
  }

  const source = readFileSync(sourcePath, 'utf8');
  const expected = bannerFor(contract.source) + source;
  const actual = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : '';

  if (write) {
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, expected, 'utf8');
    console.log(`已生成 ${relative(ROOT, targetPath)}`);
    continue;
  }

  if (!actual) {
    console.log(`缺少 ${contract.target}，请运行 node scripts/check-contracts.mjs --write`);
    failed = true;
    continue;
  }

  if (actual !== expected) {
    console.log(`契约漂移：${label} 不一致。`);
    console.log('修复：node scripts/check-contracts.mjs --write');
    failed = true;
    continue;
  }

  console.log(`契约一致：${label}（${source.split('\n').length} 行）`);
}

if (failed) process.exit(1);
