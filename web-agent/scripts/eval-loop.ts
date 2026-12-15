/**
 * 工具循环验收回放（eval:loop v3）：考「在真实工具循环里能不能把活干完」，不考「记不记得住我们的代码」。
 *
 * 与 eval:live（单轮问答）的区别：这里真的起 Kernel + RunService + AgentRunner，模型自己发现工具、
 * 自己调用、自己检查产物；判分全部是机器可验证的文件断言，没有 LLM judge。
 *
 * 多目标矩阵：
 *   EVAL_TARGETS=evals/targets.json node --import tsx scripts/eval-loop.ts --repeat 3
 *   或旧用法（同一线路多模型）：
 *   EVAL_BASE_URL=... EVAL_API_KEY=... EVAL_MODELS=spark-x2.6,glm-4.6 ...
 *
 * 目标文件只描述连接信息；maxCalls / timeout / checks 只能来自任务包，
 * 任何按模型放宽验收的字段都会被 targets.ts 拒绝。
 */
import 'dotenv/config';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAgentMode, modeFromLegacy, type AgentMode } from '../core/chat/mode-policy';
import { TASKS } from '../evals/tasks';
import { runCase, type LoopConfig, type Sample } from '../evals/loop/harness';
import { buildReport, writeSummary, type Report } from '../evals/loop/report';
import { loadTargetsFile, targetsFromLegacyEnv, type EvalTarget } from '../evals/loop/targets';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (flag: string) => {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const has = (flag: string) => process.argv.includes(flag);

const casesFilter = (arg('--cases') ?? process.env.EVAL_CASES ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);
const selected = casesFilter.length ? TASKS.filter((task) => casesFilter.includes(task.id)) : TASKS;

if (has('--list')) {
  for (const task of selected) {
    const extras = [task.maxCalls ? `maxCalls=${task.maxCalls}` : '', task.plugins?.length ? `plugins=+${task.plugins.join(',')}` : '']
      .filter(Boolean)
      .join(' ');
    console.log(`${task.id.padEnd(20)} ${task.name}${extras ? `  (${extras})` : ''}`);
  }
  process.exit(0);
}

const repeat = Math.max(1, Number(arg('--repeat') ?? process.env.EVAL_REPEAT) || 5);
const maxCalls = Math.max(4, Number(arg('--max-calls') ?? process.env.EVAL_MAX_CALLS) || 16);
const caseTimeoutMs = Math.max(30_000, Number(arg('--timeout') ?? process.env.EVAL_CASE_TIMEOUT_MS) || 240_000);
const requestTimeoutMs = Math.max(15_000, Number(process.env.EVAL_REQUEST_TIMEOUT_MS) || 180_000);
const meter = (arg('--meter') ?? process.env.EVAL_METER ?? 'off').toLowerCase() === 'on';
const historyEditRaw = arg('--history-edit') ?? process.env.EVAL_HISTORY_EDIT;
const historyEdit = historyEditRaw?.toLowerCase() === 'on';
/** 三档模式；--profile 保留一版兼容，freehand→minimal、guided→standard。 */
const modeArg = (arg('--mode') ?? process.env.EVAL_AGENT_MODE)?.toLowerCase();
const profileArg = (arg('--profile') ?? process.env.EVAL_PROFILE)?.toLowerCase();
if (modeArg && !isAgentMode(modeArg)) {
  console.error('[eval:loop] --mode / EVAL_AGENT_MODE 只能是 minimal、standard 或 full。');
  process.exit(2);
}
if (profileArg && profileArg !== 'guided' && profileArg !== 'freehand') {
  console.error('[eval:loop] --profile / EVAL_PROFILE 只能是 guided 或 freehand。');
  process.exit(2);
}
const agentMode: AgentMode = isAgentMode(modeArg) ? modeArg : modeFromLegacy(profileArg);
if (modeArg && profileArg && modeFromLegacy(profileArg) !== agentMode) {
  console.error('[eval:loop] --mode 与 --profile 指向不同模式，请只保留一个口径。');
  process.exit(2);
}
const meterOn = agentMode === 'minimal' || agentMode === 'full' || meter;
const historyEditOn = historyEditRaw === undefined ? agentMode !== 'standard' : historyEdit;
const maxTurns = Number(arg('--max-turns') ?? process.env.EVAL_MAX_TURNS) || undefined;
const targetsPath = arg('--targets') ?? process.env.EVAL_TARGETS;

let targets: EvalTarget[];
if (targetsPath) {
  if (arg('--models') || process.env.EVAL_MODELS) {
    console.error('[eval:loop] --targets / EVAL_TARGETS 与 --models / EVAL_MODELS 不能同时使用。');
    process.exit(2);
  }
  targets = loadTargetsFile(resolve(root, targetsPath));
} else {
  const baseUrl = process.env.EVAL_BASE_URL;
  const apiKey = process.env.EVAL_API_KEY;
  const models = (arg('--models') ?? process.env.EVAL_MODELS ?? process.env.EVAL_MODEL ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (!baseUrl || !apiKey || !models.length) {
    console.log('[eval:loop] 需要 EVAL_TARGETS 目标文件，或 EVAL_BASE_URL / EVAL_API_KEY / EVAL_MODELS；未发送任何模型请求。');
    process.exit(2);
  }
  const provider = arg('--provider') ?? process.env.EVAL_PROVIDER;
  const protocol = arg('--protocol') ?? process.env.EVAL_PROTOCOL;
  targets = targetsFromLegacyEnv({
    baseUrl,
    apiKey,
    models,
    ...(provider ? { provider } : {}),
    ...(protocol ? { protocol } : {}),
  });
}
if (!selected.length) throw new Error(`没有匹配的任务: ${casesFilter.join(',')}`);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = resolve(root, process.env.EVAL_REPORT_DIR ?? join('evals', 'reports', 'loop-matrix', stamp));
if (existsSync(join(output, 'report.json'))) throw new Error('报告目录已存在，换一个 EVAL_REPORT_DIR');
mkdirSync(output, { recursive: true });

const config: LoopConfig = {
  root,
  targets,
  requestTimeoutMs,
  maxCalls,
  caseTimeoutMs,
  agentMode,
  agentMeter: meterOn,
  agentHistoryEdit: historyEditRaw === undefined ? undefined : historyEdit,
  ...(maxTurns === undefined ? {} : { maxTurns }),
};
const startedAt = new Date().toISOString();
const samples: Sample[] = [];
const build = (): Report =>
  buildReport({
    targets,
    tasks: selected,
    repeat,
    maxCalls,
    caseTimeoutMs,
    startedAt,
    samples,
    agentMode,
    meter: meterOn,
    historyEdit: historyEditOn,
  });

for (const target of targets) {
  for (const task of selected) {
    for (let round = 1; round <= repeat; round += 1) {
      const dir = join(output, 'cases', `${target.id.replace(/[^\w.-]+/g, '_')}-${task.id}-${round}`);
      mkdirSync(dir, { recursive: true });
      const sample = await runCase(target, task, dir, config);
      samples.push(sample);
      const mark = sample.passed ? 'PASS' : 'FAIL';
      const failed = sample.checks.filter((item) => !item.passed).map((item) => item.name);
      console.log(
        `${mark} ${target.id} · ${task.id} #${round}  ${sample.elapsedMs}ms calls=${sample.calls} turns=${sample.turns} status=${sample.status} forced=${sample.forcedFinal ? 'yes' : 'no'} approvals=${sample.approvals} notices=${sample.notices?.join('/') ?? '-'}`,
      );
      if (failed.length) console.log(`     未过: ${failed.join(' / ')}${sample.error ? ` (${sample.error})` : ''}`);
      writeFileSync(join(output, 'report.json'), JSON.stringify(build(), null, 2));
    }
  }
}

const report = build();
writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
const summaryPath = writeSummary(report, output);

console.log('\n任务 × 目标 完成率：');
for (const task of selected) {
  const cells = targets.map((target) => {
    const rows = samples.filter((item) => item.target === target.id && item.task === task.id);
    const passed = rows.filter((item) => item.passed).length;
    return `${target.id}=${passed}/${rows.length}`;
  });
  console.log(`  ${task.id.padEnd(20)} ${cells.join('  ')}`);
}
const perTarget = report.summary.byTarget;
const firstTarget = perTarget[0];
if (!firstTarget) throw new Error('没有可汇总的目标');
const worst = perTarget.reduce((low, item) => (item.passed / item.total < low.passed / low.total ? item : low), firstTarget);
const best = Math.max(...perTarget.map((item) => item.passed / item.total));
console.log(
  `\n下限（最弱目标完成率）= ${((worst.passed / worst.total) * 100).toFixed(1)}%（${worst.target}）；上限 = ${(best * 100).toFixed(1)}%`,
);
console.log(`[eval:loop] 可比性：${report.acceptance.comparable ? '可比' : `不可比（${report.acceptance.issues.join('；')}）`}`);
console.log(`[eval:loop] 报告：${summaryPath}`);
process.exit(samples.every((item) => item.passed) && report.acceptance.comparable ? 0 : 1);
