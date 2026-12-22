import type { Check } from '../tasks/types';
import type { OutcomeCategory, OutcomeDifficulty } from './types';

export type OutcomeHarness = 'maharness' | 'baseline';

export interface OutcomeSample {
  harness: OutcomeHarness;
  target: string;
  provider: string;
  model: string;
  task: string;
  category: OutcomeCategory;
  difficulty: OutcomeDifficulty;
  passed: boolean;
  checks: Check[];
  checksPassed: number;
  checksTotal: number;
  checkRate: number;
  status: string;
  elapsedMs: number;
  calls: number;
  turns: number;
  costUsd: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  toolCalls: string[];
  approvals: number;
  error?: string;
  runError?: string;
  manualEdits?: number;
  accepted?: boolean;
  reviewNotes?: string;
}

export interface OutcomeSummary {
  trials: number;
  passed: number;
  passRate: number;
  avgCheckRate: number;
  avgElapsedMs: number;
  p95ElapsedMs: number;
  avgCalls: number;
  totalKnownCostUsd: number;
  avgKnownCostUsd: number | null;
  unknownCostTrials: number;
  totalTokensIn: number;
  totalTokensOut: number;
  reviewedTrials: number;
  avgManualEdits: number | null;
  acceptedRate: number | null;
}

export interface SummaryDelta {
  passRate: number;
  avgCheckRate: number;
  avgElapsedMs: number;
  avgCalls: number;
  avgKnownCostUsd: number | null;
  avgManualEdits: number | null;
}

export interface SummaryComparison {
  baseline: OutcomeSummary;
  deltas: SummaryDelta;
  regressions: string[];
}

export interface OutcomeTaskMeta {
  id: string;
  category: OutcomeCategory;
  difficulty: OutcomeDifficulty;
  name: string;
  rubric: string;
}

export interface OutcomeReport {
  schema: 1;
  suite: { version: number; fingerprint: string; tasks: OutcomeTaskMeta[] };
  startedAt: string;
  finishedAt: string;
  repeat: number;
  budgets: { maxCalls: number; caseTimeoutMs: number };
  overall: OutcomeSummary;
  byGroup: Array<{ harness: OutcomeHarness; target: string; provider: string; model: string; summary: OutcomeSummary }>;
  byCategory: Array<{ harness: OutcomeHarness; category: OutcomeCategory; summary: OutcomeSummary }>;
  samples: OutcomeSample[];
  baselineReport?: { path: string; sameSuite: boolean; baselineFingerprint: string; comparison: SummaryComparison };
  baselineHarness?: SummaryComparison;
  humanReview: { reviewed: number; avgManualEdits: number | null; acceptedRate: number | null };
}

const round = (value: number, digits = 4): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

function percentile(values: number[], ratio: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index] ?? 0;
}

export function summarizeSamples(samples: OutcomeSample[]): OutcomeSummary {
  const trials = samples.length;
  const passed = samples.filter((sample) => sample.passed).length;
  const checkRate = trials ? samples.reduce((sum, sample) => sum + sample.checkRate, 0) / trials : 0;
  const elapsed = samples.map((sample) => sample.elapsedMs);
  const knownCosts = samples.map((sample) => sample.costUsd).filter((cost): cost is number => typeof cost === 'number');
  const manual = samples.map((sample) => sample.manualEdits).filter((value): value is number => typeof value === 'number');
  const reviewed = samples.filter((sample) => typeof sample.manualEdits === 'number' || typeof sample.accepted === 'boolean');
  const accepted = reviewed.filter((sample) => sample.accepted === true).length;
  return {
    trials,
    passed,
    passRate: trials ? round(passed / trials) : 0,
    avgCheckRate: round(checkRate),
    avgElapsedMs: trials ? Math.round(elapsed.reduce((sum, value) => sum + value, 0) / trials) : 0,
    p95ElapsedMs: Math.round(percentile(elapsed, 0.95)),
    avgCalls: trials ? round(samples.reduce((sum, sample) => sum + sample.calls, 0) / trials, 2) : 0,
    totalKnownCostUsd: round(
      knownCosts.reduce((sum, value) => sum + value, 0),
      6,
    ),
    avgKnownCostUsd: knownCosts.length ? round(knownCosts.reduce((sum, value) => sum + value, 0) / knownCosts.length, 6) : null,
    unknownCostTrials: trials - knownCosts.length,
    totalTokensIn: samples.reduce((sum, sample) => sum + (sample.tokensIn ?? 0), 0),
    totalTokensOut: samples.reduce((sum, sample) => sum + (sample.tokensOut ?? 0), 0),
    reviewedTrials: reviewed.length,
    avgManualEdits: manual.length ? round(manual.reduce((sum, value) => sum + value, 0) / manual.length, 2) : null,
    acceptedRate: reviewed.length ? round(accepted / reviewed.length) : null,
  };
}

export function compareSummaries(current: OutcomeSummary, baseline: OutcomeSummary): SummaryComparison {
  const deltas: SummaryDelta = {
    passRate: round(current.passRate - baseline.passRate),
    avgCheckRate: round(current.avgCheckRate - baseline.avgCheckRate),
    avgElapsedMs: current.avgElapsedMs - baseline.avgElapsedMs,
    avgCalls: round(current.avgCalls - baseline.avgCalls, 2),
    avgKnownCostUsd:
      current.avgKnownCostUsd === null || baseline.avgKnownCostUsd === null
        ? null
        : round(current.avgKnownCostUsd - baseline.avgKnownCostUsd, 6),
    avgManualEdits:
      current.avgManualEdits === null || baseline.avgManualEdits === null
        ? null
        : round(current.avgManualEdits - baseline.avgManualEdits, 2),
  };
  const regressions: string[] = [];
  if (deltas.passRate < 0) regressions.push(`任务成功率下降 ${Math.abs(deltas.passRate * 100).toFixed(1)} 个百分点`);
  if (deltas.avgCheckRate < 0) regressions.push(`平均检查通过率下降 ${Math.abs(deltas.avgCheckRate * 100).toFixed(1)} 个百分点`);
  return { baseline, deltas, regressions };
}

export interface BuildOutcomeReportInput {
  startedAt: string;
  finishedAt: string;
  repeat: number;
  maxCalls: number;
  caseTimeoutMs: number;
  suiteVersion: number;
  suiteFingerprint: string;
  tasks: OutcomeTaskMeta[];
  samples: OutcomeSample[];
  baselineReport?: { path: string; report: OutcomeReport };
}

export function buildOutcomeReport(input: BuildOutcomeReportInput): OutcomeReport {
  const { samples } = input;
  const overall = summarizeSamples(samples);
  const groupKeys = [...new Set(samples.map((sample) => `${sample.harness}\u0000${sample.target}`))];
  const byGroup = groupKeys.map((key) => {
    const [harness, target] = key.split('\u0000') as [OutcomeHarness, string];
    const rows = samples.filter((sample) => sample.harness === harness && sample.target === target);
    const first = rows[0];
    return {
      harness,
      target,
      provider: first?.provider ?? '',
      model: first?.model ?? '',
      summary: summarizeSamples(rows),
    };
  });
  const harnesses = [...new Set(samples.map((sample) => sample.harness))];
  const categories = [...new Set(samples.map((sample) => sample.category))];
  const byCategory = harnesses.flatMap((harness) =>
    categories
      .map((category) => {
        const rows = samples.filter((sample) => sample.harness === harness && sample.category === category);
        return rows.length ? { harness, category, summary: summarizeSamples(rows) } : null;
      })
      .filter((entry): entry is { harness: OutcomeHarness; category: OutcomeCategory; summary: OutcomeSummary } => entry !== null),
  );
  const maharnessSummary = summarizeSamples(samples.filter((sample) => sample.harness === 'maharness'));
  const baselineSummary = summarizeSamples(samples.filter((sample) => sample.harness === 'baseline'));
  const baselineHarness =
    samples.some((sample) => sample.harness === 'baseline') && samples.some((sample) => sample.harness === 'maharness')
      ? compareSummaries(maharnessSummary, baselineSummary)
      : undefined;
  let baselineReport: OutcomeReport['baselineReport'];
  if (input.baselineReport) {
    const baseline = input.baselineReport.report;
    const sameSuite = baseline.suite?.fingerprint === input.suiteFingerprint;
    baselineReport = {
      path: input.baselineReport.path,
      sameSuite,
      baselineFingerprint: baseline.suite?.fingerprint ?? '',
      comparison: compareSummaries(overall, baseline.overall),
    };
  }
  return {
    schema: 1,
    suite: { version: input.suiteVersion, fingerprint: input.suiteFingerprint, tasks: input.tasks },
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    repeat: input.repeat,
    budgets: { maxCalls: input.maxCalls, caseTimeoutMs: input.caseTimeoutMs },
    overall,
    byGroup,
    byCategory,
    samples,
    ...(baselineReport ? { baselineReport } : {}),
    ...(baselineHarness ? { baselineHarness } : {}),
    humanReview: {
      reviewed: overall.reviewedTrials,
      avgManualEdits: overall.avgManualEdits,
      acceptedRate: overall.acceptedRate,
    },
  };
}

export interface ManualReviewEntry {
  task: string;
  harness?: OutcomeHarness;
  target?: string;
  manualEdits?: number;
  accepted?: boolean;
  notes?: string;
}

export function normalizeManualReviews(input: unknown): ManualReviewEntry[] {
  const raw = (input as { reviews?: unknown })?.reviews;
  if (!Array.isArray(raw)) throw new Error('人工复核文件需要 reviews 数组');
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`reviews[${index}] 必须是对象`);
    const entry = item as Record<string, unknown>;
    if (typeof entry.task !== 'string' || !entry.task.trim()) throw new Error(`reviews[${index}].task 必须是非空字符串`);
    if (entry.harness !== undefined && entry.harness !== 'maharness' && entry.harness !== 'baseline')
      throw new Error(`reviews[${index}].harness 只能是 maharness 或 baseline`);
    if (
      entry.manualEdits !== undefined &&
      (typeof entry.manualEdits !== 'number' || !Number.isFinite(entry.manualEdits) || entry.manualEdits < 0)
    )
      throw new Error(`reviews[${index}].manualEdits 必须是非负数`);
    if (entry.accepted !== undefined && typeof entry.accepted !== 'boolean') throw new Error(`reviews[${index}].accepted 必须是布尔值`);
    return {
      task: entry.task,
      ...(typeof entry.harness === 'string' ? { harness: entry.harness as OutcomeHarness } : {}),
      ...(typeof entry.target === 'string' ? { target: entry.target } : {}),
      ...(typeof entry.manualEdits === 'number' ? { manualEdits: entry.manualEdits } : {}),
      ...(typeof entry.accepted === 'boolean' ? { accepted: entry.accepted } : {}),
      ...(typeof entry.notes === 'string' ? { notes: entry.notes } : {}),
    };
  });
}

/** 把人工复核结果挂到匹配的样本上（task 必填，harness/target 缺省匹配全部）。 */
export function applyManualReviews(samples: OutcomeSample[], reviews: ManualReviewEntry[]): OutcomeSample[] {
  return samples.map((sample) => {
    const review = reviews.find(
      (entry) =>
        entry.task === sample.task &&
        (entry.harness === undefined || entry.harness === sample.harness) &&
        (entry.target === undefined || entry.target === sample.target),
    );
    if (!review) return sample;
    return {
      ...sample,
      ...(typeof review.manualEdits === 'number' ? { manualEdits: review.manualEdits } : {}),
      ...(typeof review.accepted === 'boolean' ? { accepted: review.accepted } : {}),
      ...(review.notes ? { reviewNotes: review.notes } : {}),
    };
  });
}

function summaryRows(summary: OutcomeSummary): string[][] {
  return [
    ['Trial 数', String(summary.trials)],
    ['通过数 / 成功率', `${summary.passed} / ${(summary.passRate * 100).toFixed(1)}%`],
    ['平均检查通过率', `${(summary.avgCheckRate * 100).toFixed(1)}%`],
    ['平均耗时 (ms)', String(summary.avgElapsedMs)],
    ['P95 耗时 (ms)', String(summary.p95ElapsedMs)],
    ['平均模型调用', String(summary.avgCalls)],
    ['平均成本 (USD，仅已上报)', summary.avgKnownCostUsd === null ? '未知' : String(summary.avgKnownCostUsd)],
    ['成本未知的 Trial', String(summary.unknownCostTrials)],
    ['Tokens In / Out', `${summary.totalTokensIn} / ${summary.totalTokensOut}`],
    [
      '人工改动均值 / 接受率',
      `${summary.avgManualEdits ?? '未复核'} / ${summary.acceptedRate === null ? '未复核' : `${(summary.acceptedRate * 100).toFixed(1)}%`}`,
    ],
  ];
}

function keyValueTable(rows: string[][]): string {
  const body = rows.map(([key, value]) => `| ${key} | ${value} |`).join('\n');
  return `| 指标 | 值 |\n| --- | --- |\n${body}`;
}

export function renderSummaryMarkdown(report: OutcomeReport): string {
  const lines: string[] = [];
  lines.push('# Outcome Benchmark 报告', '');
  lines.push(`- 套件指纹：\`${report.suite.fingerprint.slice(0, 16)}\`（v${report.suite.version}，${report.suite.tasks.length} 题）`);
  lines.push(`- 时间：${report.startedAt} → ${report.finishedAt}（repeat=${report.repeat}）`);
  lines.push(`- 预算：单题 maxCalls=${report.budgets.maxCalls}，超时 ${report.budgets.caseTimeoutMs} ms`, '');
  lines.push('## 总体', '', keyValueTable(summaryRows(report.overall)), '');
  lines.push(
    '## 按 Harness / 目标',
    '',
    '| Harness | 目标 | 模型 | 通过率 | 检查通过率 | 平均耗时 (ms) | 平均调用 | 平均成本 (USD) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const group of report.byGroup) {
    const s = group.summary;
    lines.push(
      `| ${group.harness} | ${group.target} | ${group.model} | ${(s.passRate * 100).toFixed(1)}% (${s.passed}/${s.trials}) | ${(s.avgCheckRate * 100).toFixed(1)}% | ${s.avgElapsedMs} | ${s.avgCalls} | ${s.avgKnownCostUsd === null ? '未知' : s.avgKnownCostUsd} |`,
    );
  }
  lines.push(
    '',
    '## 按类别',
    '',
    '| Harness | 类别 | 通过率 | 检查通过率 | 平均耗时 (ms) | 平均调用 |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  for (const entry of report.byCategory) {
    const s = entry.summary;
    lines.push(
      `| ${entry.harness} | ${entry.category} | ${(s.passRate * 100).toFixed(1)}% (${s.passed}/${s.trials}) | ${(s.avgCheckRate * 100).toFixed(1)}% | ${s.avgElapsedMs} | ${s.avgCalls} |`,
    );
  }
  const comparison = report.baselineReport?.comparison ?? report.baselineHarness;
  if (comparison) {
    lines.push(
      '',
      '## 基线对比',
      '',
      keyValueTable([
        ['成功率变化', `${(comparison.deltas.passRate * 100).toFixed(1)} 个百分点`],
        ['检查通过率变化', `${(comparison.deltas.avgCheckRate * 100).toFixed(1)} 个百分点`],
        ['平均耗时变化 (ms)', String(comparison.deltas.avgElapsedMs)],
        ['平均调用变化', String(comparison.deltas.avgCalls)],
        ['平均成本变化 (USD)', comparison.deltas.avgKnownCostUsd === null ? '未知' : String(comparison.deltas.avgKnownCostUsd)],
        ['平均人工改动变化', comparison.deltas.avgManualEdits === null ? '未复核' : String(comparison.deltas.avgManualEdits)],
        ['回归项', comparison.regressions.length ? comparison.regressions.join('；') : '无'],
      ]),
    );
    if (report.baselineReport && !report.baselineReport.sameSuite) lines.push('', '> 注意：基线报告套件指纹不同，不能直接横向比较。');
  }
  if (report.humanReview.reviewed > 0) {
    lines.push('', '## 人工复核', '', `- 已复核 Trial：${report.humanReview.reviewed}`);
    lines.push(`- 平均人工改动：${report.humanReview.avgManualEdits ?? '未记录'}`);
    lines.push(
      `- 接受率：${report.humanReview.acceptedRate === null ? '未记录' : `${(report.humanReview.acceptedRate * 100).toFixed(1)}%`}`,
    );
  }
  const failed = report.samples.filter((sample) => !sample.passed);
  if (failed.length) {
    lines.push('', '## 未通过明细', '');
    for (const sample of failed) {
      const failedChecks = sample.checks.filter((item) => !item.passed).map((item) => item.name);
      lines.push(`- ${sample.harness} · ${sample.target} · ${sample.task}：${failedChecks.join(' / ') || sample.error || sample.status}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
