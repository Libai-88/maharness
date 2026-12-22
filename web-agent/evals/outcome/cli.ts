import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTargetsFile, targetsFromLegacyEnv, type EvalTarget } from '../loop/targets';
import type { LoopConfig } from '../loop/harness';
import {
  applyManualReviews,
  buildOutcomeReport,
  normalizeManualReviews,
  renderSummaryMarkdown,
  summarizeSamples,
  type OutcomeReport,
  type OutcomeSample,
} from './report';
import { runOutcomeBaselineCase, runOutcomeMaharnessCase } from './run';
import { OUTCOME_SUITE_VERSION, selfCheckSuite, suiteFingerprint } from './suite';
import { OUTCOME_TASKS } from './tasks';
import { OUTCOME_CATEGORIES, type OutcomeCategory, type OutcomeTask } from './types';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function flagValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function numberOption(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function readJsonFile<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function selectTasks(args: string[]): OutcomeTask[] {
  const cases = (flagValue(args, '--cases') ?? process.env.OUTCOME_CASES ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const categories = (flagValue(args, '--categories') ?? process.env.OUTCOME_CATEGORIES ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const invalid = categories.filter((item) => !OUTCOME_CATEGORIES.includes(item as OutcomeCategory));
  if (invalid.length) throw new Error(`未知类别：${invalid.join(', ')}；可选 ${OUTCOME_CATEGORIES.join(' / ')}`);
  return OUTCOME_TASKS.filter(
    (task) => (!cases.length || cases.includes(task.id)) && (!categories.length || categories.includes(task.category)),
  );
}

function resolveTargets(args: string[]): EvalTarget[] {
  const targetsPath = flagValue(args, '--targets') ?? process.env.EVAL_TARGETS;
  if (targetsPath) return loadTargetsFile(resolve(ROOT, targetsPath));
  const baseUrl = process.env.EVAL_BASE_URL;
  const apiKey = process.env.EVAL_API_KEY;
  const models = (flagValue(args, '--models') ?? process.env.EVAL_MODELS ?? process.env.EVAL_MODEL ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (!baseUrl || !apiKey || !models.length) return [];
  const provider = flagValue(args, '--provider') ?? process.env.EVAL_PROVIDER;
  const protocol = flagValue(args, '--protocol') ?? process.env.EVAL_PROTOCOL;
  return targetsFromLegacyEnv({
    baseUrl,
    apiKey,
    models,
    ...(provider ? { provider } : {}),
    ...(protocol ? { protocol } : {}),
  });
}

function logSample(sample: OutcomeSample, round: number): void {
  const mark = sample.passed ? 'PASS' : 'FAIL';
  console.log(
    `${mark} ${sample.category} · ${sample.harness} · ${sample.target} · ${sample.task} #${round}  checks=${sample.checksPassed}/${sample.checksTotal} elapsed=${sample.elapsedMs}ms calls=${sample.calls} status=${sample.status}`,
  );
  const failed = sample.checks.filter((item) => !item.passed).map((item) => item.name);
  if (failed.length) console.log(`     未过: ${failed.join(' / ')}${sample.error ? ` (${sample.error})` : ''}`);
}

function listTasks(tasks: OutcomeTask[]): number {
  for (const task of tasks) {
    const plugins = task.plugins?.length ? ` plugins=+${task.plugins.join(',')}` : '';
    console.log(`${task.id.padEnd(34)} ${task.category.padEnd(9)} ${task.difficulty.padEnd(7)} ${task.name}${plugins}`);
  }
  console.log(`合计 ${tasks.length} 题`);
  return 0;
}

function printSelfCheck(result: Awaited<ReturnType<typeof selfCheckSuite>>): number {
  const categories = Object.entries(result.byCategory)
    .map(([category, count]) => `${category}=${count}`)
    .join(' ');
  console.log(`[outcome:self-check] ${result.passed ? 'PASS' : 'FAIL'} tasks=${result.tasks} (${categories}) ${result.durationMs}ms`);
  for (const issue of result.issues) console.log(`  - ${issue}`);
  return result.passed ? 0 : 1;
}

function buildReport(input: {
  startedAt: string;
  repeat: number;
  maxCalls: number;
  caseTimeoutMs: number;
  tasks: OutcomeTask[];
  samples: OutcomeSample[];
  baselineReportPath?: string;
  baselineReport?: OutcomeReport;
}): OutcomeReport {
  return buildOutcomeReport({
    startedAt: input.startedAt,
    finishedAt: new Date().toISOString(),
    repeat: input.repeat,
    maxCalls: input.maxCalls,
    caseTimeoutMs: input.caseTimeoutMs,
    suiteVersion: OUTCOME_SUITE_VERSION,
    suiteFingerprint: suiteFingerprint(),
    tasks: input.tasks.map((task) => ({
      id: task.id,
      category: task.category,
      difficulty: task.difficulty,
      name: task.name,
      rubric: task.rubric,
    })),
    samples: input.samples,
    ...(input.baselineReportPath && input.baselineReport
      ? { baselineReport: { path: input.baselineReportPath, report: input.baselineReport } }
      : {}),
  });
}

async function runLive(args: string[], tasks: OutcomeTask[]): Promise<number> {
  const targets = resolveTargets(args);
  if (!targets.length) {
    console.error(
      '[outcome:eval] 需要 --targets <evals/targets.json> 或环境变量 EVAL_BASE_URL / EVAL_API_KEY / EVAL_MODELS；未发送任何模型请求。可先用 --self-check 校验题目。',
    );
    return 2;
  }
  const repeat = Math.trunc(numberOption(flagValue(args, '--repeat') ?? process.env.OUTCOME_REPEAT, 1, 1, 20));
  const maxCalls = Math.trunc(numberOption(flagValue(args, '--max-calls') ?? process.env.OUTCOME_MAX_CALLS, 20, 4, 200));
  const caseTimeoutMs = Math.trunc(
    numberOption(flagValue(args, '--timeout') ?? process.env.OUTCOME_CASE_TIMEOUT_MS, 240_000, 30_000, 900_000),
  );
  const requestTimeoutMs = Math.trunc(numberOption(process.env.OUTCOME_REQUEST_TIMEOUT_MS, 180_000, 15_000, 600_000));
  const minPassRate = numberOption(flagValue(args, '--min-pass-rate') ?? process.env.OUTCOME_MIN_PASS_RATE, 1, 0, 1);
  const baselineCommand = flagValue(args, '--baseline-command') ?? process.env.OUTCOME_BASELINE_CMD;
  const baselineReportPath = flagValue(args, '--baseline-report');
  const baselineReport = baselineReportPath ? readJsonFile<OutcomeReport>(resolve(ROOT, baselineReportPath)) : undefined;
  if (baselineReport && (baselineReport.schema !== 1 || !baselineReport.overall || !baselineReport.suite?.fingerprint)) {
    throw new Error('基线报告格式无效：需要 outcome report schema=1');
  }
  const manualReviewPath = flagValue(args, '--manual-review');
  const manualReviews = manualReviewPath ? normalizeManualReviews(readJsonFile(resolve(ROOT, manualReviewPath))) : [];

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outputArg = flagValue(args, '--out') ?? process.env.OUTCOME_REPORT_DIR ?? join('evals', 'reports', 'outcome', stamp);
  const output = isAbsolute(outputArg) ? outputArg : resolve(ROOT, outputArg);
  mkdirSync(output, { recursive: true });

  const startedAt = new Date().toISOString();
  let samples: OutcomeSample[] = [];
  const config: LoopConfig = { root: ROOT, targets, requestTimeoutMs, maxCalls, caseTimeoutMs, agentMode: 'standard' };
  const persist = () => {
    const withReviews = manualReviews.length ? applyManualReviews(samples, manualReviews) : samples;
    const report = buildReport({
      startedAt,
      repeat,
      maxCalls,
      caseTimeoutMs,
      tasks,
      samples: withReviews,
      ...(baselineReportPath && baselineReport ? { baselineReportPath, baselineReport } : {}),
    });
    writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
    return report;
  };

  for (const target of targets) {
    for (const task of tasks) {
      for (let round = 1; round <= repeat; round += 1) {
        const safe = `${target.id.replace(/[^\w.-]+/g, '_')}-${task.id}-${round}`;
        const sample = await runOutcomeMaharnessCase(target, task, join(output, 'cases', safe), config);
        samples.push(sample);
        logSample(sample, round);
        persist();
        if (baselineCommand) {
          const baselineSample = await runOutcomeBaselineCase(
            target,
            task,
            join(output, 'cases-baseline', safe),
            baselineCommand,
            task.timeoutMs ?? caseTimeoutMs,
          );
          samples.push(baselineSample);
          logSample(baselineSample, round);
          persist();
        }
      }
    }
  }
  if (manualReviews.length) samples = applyManualReviews(samples, manualReviews);
  const report = persist();
  writeFileSync(join(output, 'summary.md'), renderSummaryMarkdown(report), 'utf8');
  const ours = summarizeSamples(samples.filter((sample) => sample.harness === 'maharness'));
  console.log(
    `\n[outcome:eval] 成功率 ${(ours.passRate * 100).toFixed(1)}%（${ours.passed}/${ours.trials}），平均检查通过率 ${(ours.avgCheckRate * 100).toFixed(1)}%，平均耗时 ${ours.avgElapsedMs}ms，平均成本 ${ours.avgKnownCostUsd ?? '未知'} USD`,
  );
  if (report.baselineReport && !report.baselineReport.sameSuite) console.log('[outcome:eval] 提示：基线报告套件指纹不同，不能直接横向比较');
  if (report.baselineHarness) console.log(`[outcome:eval] 基线 harness 对比：${report.baselineHarness.regressions.join('；') || '无回归'}`);
  console.log(`[outcome:eval] 报告：${join(output, 'summary.md')}`);
  const gate = ours.passRate + 1e-9 >= minPassRate;
  if (!gate) console.log(`[outcome:eval] 未达到门槛：成功率 ${(ours.passRate * 100).toFixed(1)}% < ${(minPassRate * 100).toFixed(1)}%`);
  return gate ? 0 : 1;
}

export async function runOutcomeCli(argv: string[]): Promise<number> {
  const tasks = selectTasks(argv);
  if (!tasks.length) {
    console.error('[outcome:eval] 没有匹配的任务');
    return 2;
  }
  if (hasFlag(argv, '--list')) return listTasks(tasks);
  if (hasFlag(argv, '--self-check')) {
    const result = await selfCheckSuite(tasks);
    return printSelfCheck(result);
  }
  return runLive(argv, tasks);
}
