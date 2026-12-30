#!/usr/bin/env node
/**
 * evals/run-wave65-online-watch.ts —— 模型恢复守候与 Wave 6.5 在线三阶段自动补跑
 * 用法：node node_modules/tsx/dist/cli.mjs evals/run-wave65-online-watch.ts [--wait-minutes 120] [--interval-sec 45]
 * 外部账号 401 恢复（/chat/completions 真实返回 200 且无鉴权错误）后自动依次执行：
 *   A. 三臂对照 60×3 + 三脚手架消融 60×3（w65-campaign）
 *   B. 自建招牌 bench-win-office 50 题在线评测
 *   C. SWE-bench Verified 分层 30 题在线评测（带金标可运行性对照）
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { probeModelChat } from './model-health';

const argv = process.argv.slice(2);
const arg = (k: string, d: string): string => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : d;
};

const baseUrl = arg('--base-url', process.env.EVAL_BASE_URL || 'http://127.0.0.1:3425/v1');
const apiKey = arg('--api-key', process.env.EVAL_API_KEY || '');
const model = arg('--model', process.env.EVAL_MODEL || 'workbuddy/hy4.1-flash');
const maxTokens = arg('--max-tokens', '12288');
const waitMinutes = Number(arg('--wait-minutes', '120'));
const intervalMs = Number(arg('--interval-sec', '45')) * 1000;
const tsxCli = resolve('node_modules/tsx/dist/cli.mjs');

async function main(): Promise<void> {
  const deadline = Date.now() + waitMinutes * 60_000;
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const probe = await probeModelChat({ baseUrl, apiKey, model, timeoutMs: 40_000 });
    if (probe.ok) {
      console.log(`[watch] 第 ${attempt} 次探针 HTTP ${probe.status} 恢复就绪，立即开始 Wave 6.5 在线补跑（model=${model}）`);
      break;
    }
    if (Date.now() >= deadline) {
      console.error(
        `[watch] 等待 ${waitMinutes} 分钟超时，模型端点仍未就绪（最后一次 HTTP ${probe.status}: ${probe.detail.slice(0, 200)}）。未启动任何在线跑批。`,
      );
      process.exit(2);
    }
    const remainMin = Math.max(0, Math.round((deadline - Date.now()) / 60_000));
    if (attempt === 1 || attempt % 5 === 0) {
      console.log(
        `[watch] 第 ${attempt} 次探针仍未就绪（HTTP ${probe.status}），每 ${Math.round(intervalMs / 1000)}s 重试，剩余守候窗口 ${remainMin} 分钟…`,
      );
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }

  const outSummaryDir = resolve('evals/reports/wave65-online-final');
  mkdirSync(outSummaryDir, { recursive: true });
  const env = { ...process.env, EVAL_BASE_URL: baseUrl, EVAL_API_KEY: apiKey, EVAL_MODEL: model, EVAL_PROVIDER: 'openai' };
  const stages: Array<{ name: string; args: string[] }> = [
    {
      name: 'three-way-and-ablation',
      args: [
        tsxCli,
        'evals/run-wave65-suite.ts',
        '--out',
        'evals/reports/w65-campaign',
        '--concurrency',
        '4',
        '--max-tokens',
        maxTokens,
        '--max-calls',
        '14',
        '--timeout',
        '240000',
      ],
    },
    {
      name: 'bench-win-office-50',
      args: [
        tsxCli,
        'evals/office-bench/runner.ts',
        '--base-url',
        baseUrl,
        '--api-key',
        apiKey,
        '--model',
        model,
        '--concurrency',
        '4',
        '--max-tokens',
        maxTokens,
        '--out',
        'evals/reports/bench-win-office',
      ],
    },
    {
      name: 'swe-bench-verified-30',
      args: [
        tsxCli,
        'evals/swe-bench/runner.ts',
        '--size',
        '30',
        '--seed',
        '20261230',
        '--concurrency',
        '2',
        '--base-url',
        baseUrl,
        '--api-key',
        apiKey,
        '--model',
        model,
        '--max-tokens',
        maxTokens,
        '--max-calls',
        '45',
        '--agent-timeout',
        '900000',
        '--out',
        'evals/reports/swe-bench-online',
        '--gold-dir',
        'evals/reports/swe-bench-gold-20261230',
      ],
    },
  ];
  const results: Array<{ name: string; exitCode: number; elapsedMs: number }> = [];
  for (const s of stages) {
    const t0 = Date.now();
    console.log(`[watch] STAGE START ${s.name}`);
    const r = spawnSync(process.execPath, s.args, { cwd: process.cwd(), env, stdio: 'inherit', encoding: 'utf8' });
    results.push({ name: s.name, exitCode: r.status ?? -1, elapsedMs: Date.now() - t0 });
    console.log(`[watch] STAGE END ${s.name} exit=${r.status} elapsed=${((Date.now() - t0) / 60000).toFixed(1)}min`);
    writeFileSync(
      join(outSummaryDir, 'stages.json'),
      JSON.stringify({ model, baseUrl, finishedAt: new Date().toISOString(), results }, null, 2),
      'utf8',
    );
  }
  console.log(`WAVE65_ONLINE_ALL_DONE ${JSON.stringify(results)}`);
}

main().catch((err) => {
  console.error(`[watch] FATAL ${(err as Error).stack || err}`);
  process.exit(1);
});
