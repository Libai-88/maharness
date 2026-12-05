/**
 * 工具循环评测（eval:loop v2）：考「在真实工具循环里能不能把活干完」，不考「记不记得住我们的代码」。
 *
 * 与 eval:live（单轮问答）的区别：这里真的起 Kernel + RunService + AgentRunner，模型自己发现工具、
 * 自己调用、自己检查产物；判分全部是机器可验证的文件断言，没有 LLM judge。
 *
 * 题目住在 evals/tasks/<id>/，本脚本只负责调度、打印与报告：
 *   EVAL_BASE_URL=... EVAL_API_KEY=... EVAL_MODELS=spark-x2.6 \
 *   node --import tsx scripts/eval-loop.ts [--repeat 5] [--cases a,b] [--max-calls 16]
 *   node --import tsx scripts/eval-loop.ts --list
 */
import 'dotenv/config';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASKS } from '../evals/tasks';
import { runCase, type Sample } from '../evals/loop/harness';
import { buildReport, writeSummary } from '../evals/loop/report';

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

const baseUrl = process.env.EVAL_BASE_URL;
const apiKey = process.env.EVAL_API_KEY;
const models = (arg('--models') ?? process.env.EVAL_MODELS ?? process.env.EVAL_MODEL ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);
const repeat = Math.max(1, Number(arg('--repeat') ?? process.env.EVAL_REPEAT) || 5);
const maxCalls = Math.max(4, Number(arg('--max-calls') ?? process.env.EVAL_MAX_CALLS) || 16);
const caseTimeoutMs = Math.max(30_000, Number(arg('--timeout') ?? process.env.EVAL_CASE_TIMEOUT_MS) || 240_000);
const requestTimeoutMs = Math.max(15_000, Number(process.env.EVAL_REQUEST_TIMEOUT_MS) || 180_000);
const meter = (arg('--meter') ?? process.env.EVAL_METER ?? 'off').toLowerCase() === 'on';
const historyEdit = (arg('--history-edit') ?? process.env.EVAL_HISTORY_EDIT ?? 'off').toLowerCase() === 'on';
const maxTurns = Number(arg('--max-turns') ?? process.env.EVAL_MAX_TURNS) || undefined;
if (!baseUrl || !apiKey || !models.length) {
  console.log('[eval:loop] 需要 EVAL_BASE_URL / EVAL_API_KEY / EVAL_MODELS；未发送任何模型请求。');
  process.exit(2);
}
if (!selected.length) throw new Error(`没有匹配的任务: ${casesFilter.join(',')}`);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = resolve(root, process.env.EVAL_REPORT_DIR ?? join('evals', 'reports', 'loop-matrix', stamp));
if (existsSync(join(output, 'report.json'))) throw new Error('报告目录已存在，换一个 EVAL_REPORT_DIR');
mkdirSync(output, { recursive: true });

const config = {
  root,
  endpoint: baseUrl,
  bearer: apiKey,
  requestTimeoutMs,
  maxCalls,
  caseTimeoutMs,
  agentMeter: meter,
  agentHistoryEdit: historyEdit,
  ...(maxTurns === undefined ? {} : { maxTurns }),
};
const startedAt = new Date().toISOString();
const samples: Sample[] = [];

for (const model of models) {
  for (const task of selected) {
    for (let round = 1; round <= repeat; round += 1) {
      const dir = join(output, 'cases', `${model.replace(/[^\w.-]+/g, '_')}-${task.id}-${round}`);
      mkdirSync(dir, { recursive: true });
      const sample = await runCase(model, task, dir, config);
      samples.push(sample);
      const mark = sample.passed ? 'PASS' : 'FAIL';
      const failed = sample.checks.filter((item) => !item.passed).map((item) => item.name);
      console.log(
        `${mark} ${model} · ${task.id} #${round}  ${sample.elapsedMs}ms calls=${sample.calls} turns=${sample.turns} status=${sample.status} forced=${sample.forcedFinal ? 'yes' : 'no'} approvals=${sample.approvals} notices=${sample.notices?.join('/') ?? '-'}`,
      );
      if (failed.length) console.log(`     未过: ${failed.join(' / ')}${sample.error ? ` (${sample.error})` : ''}`);
      writeFileSync(
        join(output, 'report.json'),
        JSON.stringify(buildReport({ baseUrl, models, repeat, maxCalls, startedAt, samples, meter, historyEdit }), null, 2),
      );
    }
  }
}

const report = buildReport({ baseUrl, models, repeat, maxCalls, startedAt, samples, meter, historyEdit });
writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
const summaryPath = writeSummary(report, output);

console.log('\n任务 × 模型 完成率：');
for (const task of selected) {
  const cells = models.map((model) => {
    const rows = samples.filter((item) => item.model === model && item.task === task.id);
    const passed = rows.filter((item) => item.passed).length;
    return `${model}=${passed}/${rows.length}`;
  });
  console.log(`  ${task.id.padEnd(20)} ${cells.join('  ')}`);
}
const perModel = report.summary.byModel;
const worst = perModel.reduce((low, item) => (item.passed / item.total < low.passed / low.total ? item : low), perModel[0]!);
const best = Math.max(...perModel.map((item) => item.passed / item.total));
console.log(`\n下限（最弱模型完成率）= ${((worst.passed / worst.total) * 100).toFixed(1)}%（${worst.model}）；上限 = ${(best * 100).toFixed(1)}%`);
console.log(`[eval:loop] 报告：${summaryPath}`);
process.exit(samples.every((item) => item.passed) ? 0 : 1);

