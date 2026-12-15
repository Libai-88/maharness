import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskPack } from '../tasks/types';
import type { EvalTarget, PublicTarget } from './targets';
import { publicTarget } from './targets';
import type { Sample } from './harness';
import type { AgentMode } from '../../core/chat/mode-policy';

export type FailureKind = 'case' | 'gauge' | 'model' | 'gateway';

type Bucket = {
  target: string;
  model: string;
  task: string;
  passed: number;
  total: number;
  /** 通过率 + 调用/耗时标准差：重复回放看稳定性，不只看单轮均值。 */
  passRate: number;
  callsStdev: number;
  elapsedStdev: number;
  avgCalls: number;
  avgElapsedMs: number;
  avgFirstTurnTokens: number;
  forcedFinal: number;
  costUsd: number;
};

export type AcceptanceTask = {
  id: string;
  name: string;
  fingerprint: string;
  maxCalls: number;
  timeoutMs: number;
  plugins: string[];
  checks: string[];
};

export type Acceptance = {
  schemaVersion: 1;
  suiteFingerprint: string;
  taskOrder: string[];
  tasks: AcceptanceTask[];
  /** 本矩阵覆盖的 Provider；只有一个时只能比较模型，不能外推跨 Provider 差异。 */
  providers: string[];
  /** 只有目标 × 任务 × 轮次齐全、且同一任务各目标的检查目录一致时才为 true。 */
  comparable: boolean;
  issues: string[];
  /** 本报告只使用任务包里的机器断言，不引入按模型分级的评审。 */
  machineChecksOnly: true;
};

export type Report = {
  schema: 3;
  startedAt: string;
  finishedAt: string;
  targets: PublicTarget[];
  repeat: number;
  maxCalls: number;
  /** 本轮 Agent 预设；缺省视为 standard。 */
  agentMode?: AgentMode;
  /** 该轮是否开启运行时 meter；缺省视为 false。 */
  meter?: boolean;
  /** 该轮是否挂载按需 history_edit；缺省视为 false。 */
  historyEdit?: boolean;
  acceptance: Acceptance;
  samples: Sample[];
  summary: {
    byTarget: Bucket[];
    byModel: Bucket[];
    byTask: Bucket[];
    failures: Record<FailureKind, number>;
  };
};

/** 失败归因：先排除题面/量具，再排除线路，最后才归到模型。 */
export function attribute(sample: Sample): FailureKind | undefined {
  if (sample.passed) return undefined;
  if (sample.error?.startsWith('CHECK_ERROR')) return 'case';
  if (/EVAL_CALL_LIMIT|任务已超过.*截止时间|用户设置的截止时间/.test(`${sample.error ?? ''} ${sample.runError ?? ''}`)) return 'gauge';
  if (
    /timeout|ETIMEDOUT|ECONN|fetch failed|429|rate limit|upstream|50[234]|deadline/i.test(`${sample.error ?? ''} ${sample.runError ?? ''}`)
  )
    return 'gateway';
  const artifacts = sample.checks.filter((check) => check.name !== '任务跑到终态' && !check.passed);
  return artifacts.length === 0 ? 'gauge' : 'model';
}

/**
 * 任务包指纹把题面、环境、预算和机器断言一起锁定。
 * 函数源码也进入指纹：改了一个 check 却忘记升版本，报告仍然会显示“口径已变”。
 */
export function taskFingerprint(task: TaskPack, maxCalls: number, timeoutMs: number): string {
  const stable = {
    id: task.id,
    name: task.name,
    prompt: task.prompt,
    plugins: task.plugins ?? [],
    maxCalls: task.maxCalls ?? maxCalls,
    timeoutMs: task.timeoutMs ?? timeoutMs,
    supplement: task.supplement ?? null,
    pauseAfterTurn: task.pauseAfterTurn ?? null,
    approvalPolicy: task.approvalPolicy ?? 'auto',
    requiredTools: task.requiredTools ?? [],
    expectDiscovery: task.expectDiscovery ?? false,
    expectApproval: task.expectApproval ?? false,
    setup: task.setup.toString(),
    checks: task.checks.toString(),
  };
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex').slice(0, 16);
}

export function suiteFingerprint(
  tasks: TaskPack[],
  repeat: number,
  maxCalls: number,
  caseTimeoutMs: number,
  agentMode: AgentMode = 'standard',
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        repeat,
        maxCalls,
        caseTimeoutMs,
        agentMode,
        tasks: tasks.map((task) => taskFingerprint(task, maxCalls, task.timeoutMs ?? caseTimeoutMs)),
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

function bucket(rows: Sample[], target: string, model: string, task: string): Bucket {
  const total = rows.length;
  const passed = rows.filter((row) => row.passed).length;
  return {
    target,
    model,
    task,
    passed,
    total,
    passRate: total ? passed / total : 0,
    callsStdev: stdev(rows.map((row) => row.calls)),
    elapsedStdev: stdev(rows.map((row) => row.elapsedMs)),
    avgCalls: total ? rows.reduce((sum, row) => sum + row.calls, 0) / total : 0,
    avgElapsedMs: total ? rows.reduce((sum, row) => sum + row.elapsedMs, 0) / total : 0,
    avgFirstTurnTokens: total ? rows.reduce((sum, row) => sum + (row.firstTurnTokens ?? 0), 0) / total : 0,
    forcedFinal: rows.filter((row) => row.forcedFinal).length,
    costUsd: rows.reduce((sum, row) => sum + row.costUsd, 0),
  };
}

function checkNames(sample: Sample): string[] {
  return sample.checks.map((check) => check.name).sort();
}

function acceptanceOf(input: {
  tasks: TaskPack[];
  targets: EvalTarget[];
  repeat: number;
  maxCalls: number;
  caseTimeoutMs: number;
  agentMode: AgentMode;
  samples: Sample[];
}): Acceptance {
  const issues: string[] = [];
  if (input.targets.length < 2) issues.push('矩阵只有 1 个目标，不能做比较');
  const targetIds = new Set(input.targets.map((target) => target.id));
  const taskIds = new Set(input.tasks.map((task) => task.id));
  const taskChecks: Record<string, string[]> = {};
  for (const task of input.tasks) {
    const rows = input.samples.filter((sample) => sample.task === task.id);
    if (!rows.length) {
      taskChecks[task.id] = [];
      continue;
    }
    const firstRow = rows[0];
    if (!firstRow) continue;
    const first = checkNames(firstRow);
    taskChecks[task.id] = first;
    for (const row of rows.slice(1)) {
      if (JSON.stringify(checkNames(row)) !== JSON.stringify(first)) {
        issues.push(`${task.id} 的检查目录在不同目标间不一致，不能直接比较`);
        break;
      }
    }
  }
  for (const target of input.targets) {
    for (const task of input.tasks) {
      const rows = input.samples.filter((sample) => sample.target === target.id && sample.task === task.id);
      if (rows.length !== input.repeat) {
        issues.push(`${target.id}/${task.id} 只有 ${rows.length}/${input.repeat} 轮，矩阵不完整`);
      }
    }
  }
  for (const sample of input.samples) {
    if (!targetIds.has(sample.target)) issues.push(`样本引用了未知 target: ${sample.target}`);
    if (!taskIds.has(sample.task)) issues.push(`样本引用了未知 task: ${sample.task}`);
  }
  const tasks = input.tasks.map((task) => ({
    id: task.id,
    name: task.name,
    fingerprint: taskFingerprint(task, input.maxCalls, task.timeoutMs ?? input.caseTimeoutMs),
    maxCalls: task.maxCalls ?? input.maxCalls,
    timeoutMs: task.timeoutMs ?? input.caseTimeoutMs,
    plugins: task.plugins ?? [],
    checks: taskChecks[task.id] ?? [],
  }));
  const suite = suiteFingerprint(input.tasks, input.repeat, input.maxCalls, input.caseTimeoutMs, input.agentMode);
  return {
    schemaVersion: 1,
    suiteFingerprint: suite,
    taskOrder: input.tasks.map((task) => task.id),
    tasks,
    providers: [...new Set(input.targets.map((target) => target.provider))].sort(),
    comparable: issues.length === 0,
    issues: [...new Set(issues)],
    machineChecksOnly: true,
  };
}

export function buildReport(input: {
  targets: EvalTarget[];
  tasks: TaskPack[];
  repeat: number;
  maxCalls: number;
  caseTimeoutMs: number;
  startedAt: string;
  samples: Sample[];
  agentMode?: AgentMode;
  meter?: boolean;
  historyEdit?: boolean;
}): Report {
  const agentMode = input.agentMode ?? 'standard';
  const models = [...new Set(input.targets.map((target) => target.model))];
  const byTarget = input.targets.map((target) =>
    bucket(
      input.samples.filter((row) => row.target === target.id),
      target.id,
      target.model,
      '*',
    ),
  );
  const byModel = models.map((model) =>
    bucket(
      input.samples.filter((row) => row.model === model),
      '*',
      model,
      '*',
    ),
  );
  const byTask = input.tasks.map((task) =>
    bucket(
      input.samples.filter((row) => row.task === task.id),
      '*',
      '*',
      task.id,
    ),
  );
  const failures: Record<FailureKind, number> = { case: 0, gauge: 0, model: 0, gateway: 0 };
  for (const sample of input.samples) {
    const kind = attribute(sample);
    if (kind) failures[kind] += 1;
  }
  return {
    schema: 3,
    startedAt: input.startedAt,
    finishedAt: new Date().toISOString(),
    targets: input.targets.map(publicTarget),
    repeat: input.repeat,
    maxCalls: input.maxCalls,
    agentMode,
    ...(input.meter === undefined ? {} : { meter: input.meter }),
    ...(input.historyEdit === undefined ? {} : { historyEdit: input.historyEdit }),
    acceptance: acceptanceOf({
      tasks: input.tasks,
      targets: input.targets,
      repeat: input.repeat,
      maxCalls: input.maxCalls,
      caseTimeoutMs: input.caseTimeoutMs,
      agentMode,
      samples: input.samples,
    }),
    samples: input.samples,
    summary: { byTarget, byModel, byTask, failures },
  };
}

const pct = (passed: number, total: number) => (total ? `${((passed / total) * 100).toFixed(1)}%` : '-');
const num = (value: number) => value.toFixed(1);

export function writeSummary(report: Report, output: string): string {
  const providers = report.acceptance.providers ?? [];
  const lines = [
    '# eval 验收回放报告（schema 3）',
    '',
    `- 任务包指纹：\`${report.acceptance.suiteFingerprint}\``,
    `- 可比性：${report.acceptance.comparable ? '可比' : `不可比（${report.acceptance.issues.length} 个问题）`}`,
    `- 验收口径：任务包机器断言；不按模型等级放宽`,
    `- 目标：${report.targets.map((target) => `${target.id}（${target.provider}/${target.model}）`).join('、')}`,
    `- Provider 覆盖：${providers.join('、') || '-'}${providers.length === 1 ? '（单 Provider 矩阵只比较模型，不外推跨 Provider 差异）' : ''}`,
    `- 轮次：每个目标 × 每题 ${report.repeat} 次；调用上限 ${report.maxCalls}`,
    `- Profile：${report.agentMode ?? 'standard'}`,
    `- Meter：${report.meter ? '开' : '关'}`,
    `- History edit：${report.historyEdit ? (report.agentMode === 'minimal' ? '开（lazy，会话≥2 条才挂）' : '开') : '关'}`,
    `- 时间：${report.startedAt} → ${report.finishedAt}`,
    '',
  ];
  if (report.acceptance.issues.length) {
    lines.push('## 可比性问题', '', ...report.acceptance.issues.map((issue) => `- ${issue}`), '');
  }
  lines.push(
    '## 目标 × 任务',
    '',
    '| 目标 | Provider / 模型 | 任务 | 通过 | 轮数 | 审批 | 首轮 token | 调用σ | 耗时σ | 平均调用 | 平均耗时 | 被迫收尾 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.summary.byTarget.flatMap((target) => {
      const rows = report.summary.byTask.map((task) => {
        const rows = report.samples.filter((sample) => sample.target === target.target && sample.task === task.task);
        const passed = rows.filter((sample) => sample.passed).length;
        const avgCalls = rows.length ? rows.reduce((sum, row) => sum + row.calls, 0) / rows.length : 0;
        const avgElapsed = rows.length ? rows.reduce((sum, row) => sum + row.elapsedMs, 0) / rows.length : 0;
        const callsStdev = stdev(rows.map((row) => row.calls));
        const elapsedStdev = stdev(rows.map((row) => row.elapsedMs));
        const forced = rows.filter((row) => row.forcedFinal).length;
        const avgTurns = rows.length ? rows.reduce((sum, row) => sum + row.turns, 0) / rows.length : 0;
        const approvals = rows.reduce((sum, row) => sum + row.approvals, 0);
        const firstTokens = rows.length ? rows.reduce((sum, row) => sum + (row.firstTurnTokens ?? 0), 0) / rows.length : 0;
        return `| ${target.target} | ${target.model} | ${task.task} | ${passed}/${rows.length}（${pct(passed, rows.length)}） | ${num(avgTurns)} | ${approvals} | ${num(firstTokens)} | ${num(callsStdev)} | ${num(elapsedStdev / 1000)}s | ${num(avgCalls)} | ${num(avgElapsed / 1000)}s | ${forced} |`;
      });
      return rows;
    }),
    '',
    '## 模型汇总',
    '',
    '| 模型 | 通过 | 首轮 token | 调用σ | 耗时σ | 平均调用 | 平均耗时 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...report.summary.byModel.map(
      (row) =>
        `| ${row.model} | ${row.passed}/${row.total}（${pct(row.passed, row.total)}） | ${num(row.avgFirstTurnTokens)} | ${num(row.callsStdev)} | ${num(row.elapsedStdev / 1000)}s | ${num(row.avgCalls)} | ${num(row.avgElapsedMs / 1000)}s |`,
    ),
    '',
    '## 失败归因',
    '',
    `- 题面/量具（case+gauge）：${report.summary.failures.case + report.summary.failures.gauge}`,
    `- 模型（model）：${report.summary.failures.model}`,
    `- 线路（gateway）：${report.summary.failures.gateway}`,
    '',
    '## 失败明细',
    '',
    ...report.samples
      .filter((sample) => !sample.passed)
      .map((sample) => {
        const failed = sample.checks.filter((check) => !check.passed).map((check) => check.name);
        const reason = sample.error || sample.runError;
        return `- ${sample.target} / ${sample.task}：${attribute(sample)}；未过 ${failed.join('、') || '-'}${reason ? `；${reason.slice(0, 160)}` : ''}`;
      }),
    '',
  );
  const path = join(output, 'summary.md');
  writeFileSync(path, lines.join('\n'));
  return path;
}
