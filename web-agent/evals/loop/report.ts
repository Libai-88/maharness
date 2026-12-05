import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sample } from './harness';

export type FailureKind = 'case' | 'gauge' | 'model' | 'gateway';

type Bucket = {
  model: string;
  task: string;
  passed: number;
  total: number;
  avgCalls: number;
  avgElapsedMs: number;
  forcedFinal: number;
  costUsd: number;
};

export type Report = {
  schema: 2;
  baseUrl: string;
  models: string[];
  repeat: number;
  maxCalls: number;
  /** 该轮是否开启运行时 meter；缺省视为 false。 */
  meter?: boolean;
  /** 该轮是否挂载按需 history_edit；缺省视为 false。 */
  historyEdit?: boolean;
  startedAt: string;
  finishedAt: string;
  samples: Sample[];
  summary: {
    byModel: Bucket[];
    byTask: Bucket[];
    failures: Record<FailureKind, number>;
  };
};

/** 失败归因：先排除题面/量具，再排除线路，最后才归到模型。 */
export function attribute(sample: Sample): FailureKind | undefined {
  if (sample.passed) return undefined;
  if (sample.error?.startsWith('CHECK_ERROR')) return 'case';
  if (/EVAL_CALL_LIMIT/.test(sample.error ?? '')) return 'gauge';
  if (/timeout|ETIMEDOUT|ECONN|fetch failed|429|rate limit|upstream|50[234]|deadline/i.test(`${sample.error ?? ''} ${sample.runError ?? ''}`))
    return 'gateway';
  const artifacts = sample.checks.filter((check) => check.name !== '任务跑到终态' && !check.passed);
  return artifacts.length === 0 ? 'gauge' : 'model';
}

function bucket(rows: Sample[], model: string, task: string): Bucket {
  const total = rows.length;
  return {
    model,
    task,
    passed: rows.filter((row) => row.passed).length,
    total,
    avgCalls: total ? rows.reduce((sum, row) => sum + row.calls, 0) / total : 0,
    avgElapsedMs: total ? rows.reduce((sum, row) => sum + row.elapsedMs, 0) / total : 0,
    forcedFinal: rows.filter((row) => row.forcedFinal).length,
    costUsd: rows.reduce((sum, row) => sum + row.costUsd, 0),
  };
}

export function buildReport(input: {
  baseUrl: string;
  models: string[];
  repeat: number;
  maxCalls: number;
  startedAt: string;
  samples: Sample[];
  meter?: boolean;
  historyEdit?: boolean;
}): Report {
  const byModel = input.models.map((model) => bucket(input.samples.filter((row) => row.model === model), model, '*'));
  const tasks = [...new Set(input.samples.map((row) => row.task))];
  const byTask = tasks.map((task) => bucket(input.samples.filter((row) => row.task === task), '*', task));
  const failures: Record<FailureKind, number> = { case: 0, gauge: 0, model: 0, gateway: 0 };
  for (const sample of input.samples) {
    const kind = attribute(sample);
    if (kind) failures[kind] += 1;
  }
  return {
    schema: 2,
    baseUrl: input.baseUrl,
    models: input.models,
    repeat: input.repeat,
    maxCalls: input.maxCalls,
    ...(input.meter === undefined ? {} : { meter: input.meter }),
    ...(input.historyEdit === undefined ? {} : { historyEdit: input.historyEdit }),
    startedAt: input.startedAt,
    finishedAt: new Date().toISOString(),
    samples: input.samples,
    summary: { byModel, byTask, failures },
  };
}

const pct = (passed: number, total: number) => (total ? `${((passed / total) * 100).toFixed(1)}%` : '-');
const num = (value: number) => value.toFixed(1);

export function writeSummary(report: Report, output: string): string {
  const lines = [
    '# eval:loop 报告（schema 2）',
    '',
    `- 线路：${report.baseUrl}`,
    `- 模型：${report.models.join(', ')}`,
    `- 轮次：每题 ${report.repeat} 次；调用上限 ${report.maxCalls}`,
    `- Meter：${report.meter ? '开' : '关'}`,
    `- History edit：${report.historyEdit ? '开' : '关'}`,
    `- 时间：${report.startedAt} → ${report.finishedAt}`,
    '',
    '## 完成率',
    '',
    '| 任务 | 通过 | 平均调用 | 平均耗时 | 被迫收尾 |',
    '| --- | --- | --- | --- | --- |',
    ...report.summary.byTask.map(
      (row) => `| ${row.task} | ${row.passed}/${row.total}（${pct(row.passed, row.total)}） | ${num(row.avgCalls)} | ${num(row.avgElapsedMs / 1000)}s | ${row.forcedFinal} |`,
    ),
    '',
    '## 模型汇总',
    '',
    '| 模型 | 通过 | 平均调用 | 平均耗时 |',
    '| --- | --- | --- | --- |',
    ...report.summary.byModel.map(
      (row) => `| ${row.model} | ${row.passed}/${row.total}（${pct(row.passed, row.total)}） | ${num(row.avgCalls)} | ${num(row.avgElapsedMs / 1000)}s |`,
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
        return `- ${sample.model} / ${sample.task}：${attribute(sample)}；未过 ${failed.join('、') || '-'}${sample.error ? `；${sample.error.slice(0, 160)}` : ''}`;
      }),
    '',
  ];
  const path = join(output, 'summary.md');
  writeFileSync(path, lines.join('\n'));
  return path;
}
