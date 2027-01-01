#!/usr/bin/env node
/**
 * scripts/preflight.mjs —— 提交/推送前的一键 CI 静态预检门禁。
 *
 * 背景（Wave 6.6 Slice 4 实测教训）：
 * 根 `tsc -p tsconfig.json` 不包含 `ui/`（根 typecheck 绿不代表 `ui:typecheck` 绿），
 * 而 Slice 1 合并删除 kernel 文件后若漏跑 `check:threat-model`、漏跑全量 `biome check`，
 * 都要等推上远端 CI 才失败，浪费一整轮 CI 与 Release headcheck 窗口。
 *
 * 本脚本串行执行 CI quality job 中的全部静态/类型/契约/复杂度/框架边界检查，
 * 任一步非零退出即停止并给出明确失败项。单测（`npm test`）、`eval:ci` 与 E2E 仍按 CI 独立跑。
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** @type {Array<{ name: string; cmd: string; args: string[] }>} */
const STEPS = [
  {
    name: '后端类型检查（typecheck）',
    cmd: process.execPath,
    args: [join('node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json'],
  },
  {
    name: '前端类型检查（ui:typecheck，根 tsconfig 不覆盖 ui/）',
    cmd: process.execPath,
    args: [join('node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', join('ui', 'tsconfig.json')],
  },
  {
    name: 'Biome 代码风格与 lint（0 error 基线）',
    cmd: process.execPath,
    args: [join('node_modules', '@biomejs', 'biome', 'bin', 'biome'), 'check', '.'],
  },
  { name: '威胁模型与安全测试映射', cmd: process.execPath, args: ['scripts/check-threat-model.mjs'] },
  {
    name: '分层边界（kernel/core/server 依赖方向）',
    cmd: process.execPath,
    args: ['--import', 'tsx', '--test', 'kernel/tests/dependency-boundary.spec.ts', 'server/tests/boundary.spec.ts'],
  },
  { name: '契约单一来源', cmd: process.execPath, args: ['scripts/check-contracts.mjs'] },
  { name: '契约文档事实校验', cmd: process.execPath, args: ['scripts/check-doc-facts.mjs'] },
  { name: '视觉规范事实校验（UI-VISUAL-LANGUAGE 与样式源互校）', cmd: process.execPath, args: ['scripts/check-visual-doc.mjs'] },
  { name: 'UI 设计令牌纪律（禁止裸阴影/任意圆角/紫色系）', cmd: process.execPath, args: ['scripts/check-ui-tokens.mjs'] },
  { name: '框架宪章边界与 kernel 文件/行数预算', cmd: process.execPath, args: ['scripts/framework-audit.mjs', '--check'] },
  { name: '复杂度预算（只降不升）', cmd: process.execPath, args: ['scripts/check-complexity.mjs'] },
  { name: '生产 sidecar 预编译打包（build:sidecar）', cmd: process.execPath, args: ['scripts/build-sidecar.mjs'] },
];

const totalStart = Date.now();
for (let i = 0; i < STEPS.length; i++) {
  const step = STEPS[i];
  const t0 = Date.now();
  process.stdout.write(`\n[preflight ${i + 1}/${STEPS.length}] ${step.name}\n`);
  const res = spawnSync(step.cmd, step.args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
    env: process.env,
  });
  if (res.error) {
    process.stderr.write(`[preflight] 启动失败：${step.name} -> ${res.error.message}\n`);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.stderr.write(`\n[preflight] 未通过：${step.name}（exit ${res.status}），请修复后再提交推送。\n`);
    process.exit(res.status ?? 1);
  }
  process.stdout.write(`[preflight] ✓ ${step.name}（${((Date.now() - t0) / 1000).toFixed(1)}s）\n`);
}
process.stdout.write(`\n[preflight] 全部 ${STEPS.length} 项静态门禁通过（总耗时 ${((Date.now() - totalStart) / 1000).toFixed(1)}s）。\n`);
