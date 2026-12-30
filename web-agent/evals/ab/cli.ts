/**
 * evals/ab/cli.ts —— 同模型 A/B 循环对比入口（package.json `npm run eval:ab`）
 *
 * 用法：
 *   1) 离线骨架冒烟（不需要 API Key，回放模型只验证 A/B 装置与机器判分链路）：
 *      npm run eval:ab -- --replay --repeat 1
 *   2) 真实模型同模型 A/B（A = AgentRunner 主循环，B = ReferenceLoop 极简循环）：
 *      npx tsx evals/ab/cli.ts --targets evals/ab.target.json --cases edit-verify,error-recovery --repeat 3
 *      或环境变量 EVAL_BASE_URL / EVAL_API_KEY / EVAL_MODEL 提供连接信息。
 * 注：targets 文件严禁携带 maxCalls / timeoutMs / checks 等验收覆盖字段（由 targets.ts 强制拒绝）。
 */
import 'dotenv/config';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAgentMode, type AgentMode } from '../../core/chat/mode-policy';
import { TASKS } from '../tasks';
import { WAVE65_TASKS } from '../tasks/suite-wave65';
import { isAbArmId, parseAblationFlags, type AbArmId, type ScaffoldAblationFlags } from './scaffolds';
import type { TaskPack } from '../tasks/types';
import { assertSingleTargetConfig, buildAbReport, formatAbSummary, type AbCompareReport } from './metrics';
import { runAbCase } from './run-case';
import { abReplayProvider, abSmokeTask } from './replay-fixture';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function parseAbArgs(argv: string[]) {
  const arg = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const modeRaw = (arg('--mode') ?? process.env.EVAL_AGENT_MODE ?? 'standard').toLowerCase();
  if (!isAgentMode(modeRaw)) throw new Error('--mode 只能是 minimal、standard 或 full');
  const replay = argv.includes('--replay');
  const repeat = Math.max(1, Number(arg('--repeat') ?? 1) || 1);
  const maxCalls = Math.max(4, Number(arg('--max-calls') ?? 16) || 16);
  const caseTimeoutMs = Math.max(10_000, Number(arg('--timeout') ?? 120_000) || 120_000);
  const casesFilter = (arg('--cases') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const suite = (arg('--suite') ?? 'core').toLowerCase();
  const pool: TaskPack[] = suite === 'wave65' ? WAVE65_TASKS : suite === 'all' ? [...TASKS, ...WAVE65_TASKS] : TASKS;
  const tasks: TaskPack[] = replay
    ? [abSmokeTask()]
    : casesFilter.length
      ? pool.filter((t) => casesFilter.includes(t.id))
      : suite === 'core' && !suiteExplicit(argv)
        ? TASKS.slice(0, 3)
        : pool;
  if (!tasks.length) throw new Error(`没有匹配的任务：${casesFilter.join(',')}`);
  const armsRaw = (arg('--arms') ?? 'mainloop,reference')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  for (const a of armsRaw) if (!isAbArmId(a)) throw new Error(`未知 A/B 臂: ${a}`);
  if (!armsRaw.length) throw new Error('--arms 不能为空');
  const ablationFlags: ScaffoldAblationFlags = parseAblationFlags(arg('--ablation'));
  const concurrency = Math.min(16, Math.max(1, Number(arg('--concurrency') ?? 1) || 1));
  const maxTokens = Math.max(256, Number(arg('--max-tokens') ?? 4096) || 4096);
  const requireComparable = argv.includes('--require-comparable');
  return {
    replay,
    repeat,
    maxCalls,
    caseTimeoutMs,
    agentMode: modeRaw as AgentMode,
    tasks,
    arms: armsRaw as AbArmId[],
    ablationFlags,
    concurrency,
    maxTokens,
    requireComparable,
  };
}

function suiteExplicit(argv: string[]): boolean {
  return argv.includes('--suite') || argv.includes('--cases');
}

function loadOnlineTarget(argv: string[]) {
  const targetsPath = argv.includes('--targets') ? argv[argv.indexOf('--targets') + 1] : undefined;
  if (targetsPath) {
    const raw = JSON.parse(readFileSync(resolve(root, targetsPath), 'utf8')) as { targets?: unknown[] };
    if (!raw || !Array.isArray(raw.targets) || raw.targets.length !== 1) {
      throw new Error('同模型 A/B 的 targets 文件必须且只能包含 1 个 target（A/B 两臂共享同一连接目标）');
    }
    return assertSingleTargetConfig(raw.targets[0]);
  }
  return assertSingleTargetConfig({
    id: 'ab-single-target',
    provider: process.env.EVAL_PROVIDER ?? 'openai',
    model: process.env.EVAL_MODEL ?? '',
    baseUrl: process.env.EVAL_BASE_URL ?? '',
    apiKey: process.env.EVAL_API_KEY ?? '',
  });
}

export async function runAbSuite(opts: {
  argv: string[];
  outputDir?: string;
  log?: (msg: string) => void;
}): Promise<{ report: AbCompareReport; outputDir: string }> {
  const log = opts.log ?? ((m: string) => console.log(m));
  const cfg = parseAbArgs(opts.argv);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outputDir = opts.outputDir ?? join(root, 'evals', 'reports', 'ab', cfg.replay ? `replay-${stamp}` : stamp);
  if (existsSync(join(outputDir, 'report.json'))) throw new Error(`报告已存在：${outputDir}`);
  mkdirSync(join(outputDir, 'traces'), { recursive: true });

  const target = cfg.replay
    ? assertSingleTargetConfig({
        id: 'ab-replay-target',
        provider: 'ab-replay',
        model: 'replay-fixed-model',
        baseUrl: 'https://localhost.invalid/v1',
        apiKey: 'replay-not-a-real-key',
      })
    : loadOnlineTarget(opts.argv);
  const jobs: { arm: AbArmId; task: TaskPack; r: number }[] = [];
  for (const arm of cfg.arms) for (const task of cfg.tasks) for (let r = 0; r < cfg.repeat; r++) jobs.push({ arm, task, r });
  const samples: import('./metrics').AbArmSample[] = new Array(jobs.length);
  const scratchRoot = mkdtempSync(join(tmpdir(), 'mh-ab-scratch-'));
  const started = Date.now();
  let cursor = 0;
  const runOne = async (idx: number) => {
    const { arm, task, r } = jobs[idx]!;
    const runDir = join(scratchRoot, `${arm}-${task.id}-${r}`);
    const { sample, trace } = await runAbCase({
      root,
      target,
      arm,
      task,
      maxCalls: cfg.maxCalls,
      caseTimeoutMs: cfg.caseTimeoutMs,
      agentMode: cfg.agentMode,
      dir: runDir,
      ablationFlags: cfg.ablationFlags,
      maxTokens: cfg.maxTokens,
      ...(cfg.replay ? { providerFactory: abReplayProvider } : {}),
    });
    samples[idx] = sample;
    writeFileSync(join(outputDir, 'traces', `${arm}__${task.id}__${r}.jsonl`), `${trace.map((e) => JSON.stringify(e)).join('\n')}\n`);
    const doneCount = samples.filter(Boolean).length;
    log(
      `[eval:ab] (${doneCount}/${jobs.length}) ${arm} ${task.id}#${r + 1}: passed=${sample.passed} status=${sample.status} calls=${sample.modelCalls} tokens=${sample.tokens.input}/${sample.tokens.output} elapsed=${sample.elapsedMs}ms totalElapsed=${Date.now() - started}ms`,
    );
    // 实时刷新部分样本快照，长时间跑批中途也可审计已完成进度
    writeFileSync(
      join(outputDir, 'partial-samples.json'),
      JSON.stringify({ completed: doneCount, total: jobs.length, samples: samples.filter(Boolean) }, null, 2),
    );
  };
  try {
    const workers = Array.from({ length: Math.min(cfg.concurrency, jobs.length) }, async () => {
      while (cursor < jobs.length) {
        const idx = cursor++;
        await runOne(idx);
      }
    });
    await Promise.all(workers);
  } finally {
    try {
      rmSync(scratchRoot, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      /* 忽略临时目录句柄延迟释放 */
    }
  }

  const report = buildAbReport({
    tasks: cfg.tasks,
    samples,
    provider: target.provider,
    model: target.model,
    repeat: cfg.repeat,
    maxCalls: cfg.maxCalls,
    caseTimeoutMs: cfg.caseTimeoutMs,
    agentMode: cfg.agentMode,
    mode: cfg.replay ? 'replay-smoke' : 'online',
    arms: cfg.arms,
    ablationFlags: Object.keys(cfg.ablationFlags).length ? cfg.ablationFlags : undefined,
    maxTokens: cfg.maxTokens !== 4096 ? cfg.maxTokens : undefined,
  });
  writeFileSync(join(outputDir, 'report.json'), JSON.stringify(report, null, 2));
  const summary = formatAbSummary(report);
  writeFileSync(join(outputDir, 'summary.md'), summary);
  log(`\n${summary}`);
  log(`[eval:ab] 报告与原始轨迹已写入：${outputDir}`);
  return { report, outputDir };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === resolve(process.argv[1]).toLowerCase();
if (isMain) {
  runAbSuite({ argv: process.argv.slice(2) })
    .then(({ report }) => process.exit(report.comparable ? 0 : 1))
    .catch((error) => {
      console.error(`[eval:ab] 失败：${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}
