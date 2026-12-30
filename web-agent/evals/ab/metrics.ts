/**
 * evals/ab/metrics.ts —— 同模型 A/B 评测纯指标与可比性门禁（Wave 6.0 Slice 3）
 *
 * 对比两臂：mainloop（core/chat AgentRunner） vs reference（evals/reference-loop ReferenceLoop）。
 * 所有指标只来自机器检查与同口径 Provider 包装器，不使用 LLM judge；suiteFingerprint 与 eval:loop 同源。
 */
import { parseTargets, type EvalTarget } from '../loop/targets';
import { suiteFingerprint } from '../loop/report';
import type { AgentMode } from '../../core/chat/mode-policy';
import type { Check, TaskPack } from '../tasks/types';
import type { ScaffoldAblationFlags } from './scaffolds';

export const AB_ARMS = ['mainloop', 'reference'] as const;
export type AbArmId = 'mainloop' | 'reference' | 'mainloop-enhanced';

export interface TokenBreakdown {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export interface AbArmSample {
  arm: AbArmId;
  task: string;
  model: string;
  provider: string;
  passed: boolean;
  status: string;
  modelCalls: number;
  turns: number;
  tokens: TokenBreakdown;
  costUsd: number;
  elapsedMs: number;
  checks: Check[];
  toolCalls: string[];
  approvals: number;
  answer: string;
  /** pauseAfterTurn 触发的 checkpoint 中断恢复次数。 */
  resumes?: number;
  error?: string;
}

export interface AbArmSummary {
  total: number;
  passed: number;
  passRate: number;
  avgModelCalls: number;
  avgTokens: TokenBreakdown;
  totalTokens: TokenBreakdown;
  totalCostUsd: number;
  avgCostUsd: number;
  avgElapsedMs: number;
}

export interface AbCompareReport {
  schemaVersion: 1;
  generatedAt: string;
  mode: 'online' | 'replay-smoke';
  machineChecksOnly: true;
  provider: string;
  model: string;
  agentMode: AgentMode;
  suiteFingerprint: string;
  suiteConfig: { repeat: number; maxCalls: number; caseTimeoutMs: number; agentMode: AgentMode };
  taskOrder: string[];
  selectedArms?: AbArmId[];
  ablationFlags?: ScaffoldAblationFlags;
  sampling?: { temperature: number; maxTokens: number };
  arms: { mainloop: AbArmSummary; reference: AbArmSummary; 'mainloop-enhanced'?: AbArmSummary };
  /** B − A 差值（reference − mainloop）：正值表示极简参考循环更高/更多。 */
  delta: { passRate: number; avgModelCalls: number; avgTokensInput: number; totalCostUsd: number; avgElapsedMs: number };
  /** 三臂或自选臂时其余配对差值（格式 "<rhs>-minus-<lhs>"，rhs − lhs）。 */
  pairwiseDelta?: Record<
    string,
    { passRate: number; avgModelCalls: number; avgTokensInput: number; totalCostUsd: number; avgElapsedMs: number }
  >;
  comparable: boolean;
  issues: string[];
}

const round4 = (n: number): number => Number(n.toFixed(4));

export function summarizeAbArm(records: AbArmSample[]): AbArmSummary {
  const total = records.length;
  const zero: TokenBreakdown = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  if (!total) {
    return {
      total: 0,
      passed: 0,
      passRate: 0,
      avgModelCalls: 0,
      avgTokens: zero,
      totalTokens: zero,
      totalCostUsd: 0,
      avgCostUsd: 0,
      avgElapsedMs: 0,
    };
  }
  const sumTokens = records.reduce<TokenBreakdown>(
    (acc, r) => ({
      input: acc.input + r.tokens.input,
      cacheRead: acc.cacheRead + r.tokens.cacheRead,
      cacheWrite: acc.cacheWrite + r.tokens.cacheWrite,
      output: acc.output + r.tokens.output,
    }),
    { ...zero },
  );
  const passed = records.filter((r) => r.passed).length;
  const sum = (pick: (r: AbArmSample) => number) => records.reduce((acc, r) => acc + pick(r), 0);
  return {
    total,
    passed,
    passRate: round4(passed / total),
    avgModelCalls: round4(sum((r) => r.modelCalls) / total),
    avgTokens: {
      input: round4(sumTokens.input / total),
      cacheRead: round4(sumTokens.cacheRead / total),
      cacheWrite: round4(sumTokens.cacheWrite / total),
      output: round4(sumTokens.output / total),
    },
    totalTokens: sumTokens,
    totalCostUsd: round4(sum((r) => r.costUsd)),
    avgCostUsd: round4(sum((r) => r.costUsd) / total),
    avgElapsedMs: round4(sum((r) => r.elapsedMs) / total),
  };
}

/** 复用 eval:loop 的 parseTargets，拒绝目标配置塞 maxCalls / timeoutMs / checks 等验收覆盖字段。 */
export function assertSingleTargetConfig(raw: unknown, env: NodeJS.ProcessEnv = process.env): EvalTarget {
  const targets = parseTargets({ schemaVersion: 1, targets: [raw] }, env);
  const target = targets[0];
  if (!target) throw new Error('[ab] 必须提供 1 个连接目标（A/B 两臂自动共享同一模型与 Provider）');
  return target;
}

function comparableIssues(input: { tasks: TaskPack[]; samples: AbArmSample[]; model: string; repeat: number; arms?: AbArmId[] }): string[] {
  const armList = input.arms ?? ['mainloop', 'reference'];
  const issues: string[] = [];
  if (!input.tasks.length) issues.push('任务包为空，无法比较');
  const taskIds = new Set(input.tasks.map((t) => t.id));
  for (const s of input.samples) {
    if (!taskIds.has(s.task)) issues.push(`样本引用了未知任务: ${s.task}`);
    if (s.model !== input.model) issues.push(`样本模型 ${s.model} 与目标模型 ${input.model} 不一致`);
  }
  for (const arm of armList) {
    for (const task of input.tasks) {
      const rows = input.samples.filter((s) => s.arm === arm && s.task === task.id);
      if (rows.length !== input.repeat) issues.push(`${arm}/${task.id} 只有 ${rows.length}/${input.repeat} 轮，矩阵不完整`);
    }
  }
  for (const task of input.tasks) {
    const catalog = (rows: AbArmSample[]) => [...new Set(rows.flatMap((r) => r.checks.map((c) => c.name)))].sort();
    const baseArm = armList[0] ?? 'mainloop';
    const refCatalog = JSON.stringify(catalog(input.samples.filter((s) => s.arm === baseArm && s.task === task.id)));
    for (const other of armList.slice(1)) {
      const otherCatalog = JSON.stringify(catalog(input.samples.filter((s) => s.arm === other && s.task === task.id)));
      if (otherCatalog !== refCatalog) issues.push(`${task.id} 的机器检查目录在 ${baseArm} 与 ${other} 间不一致`);
    }
  }
  return [...new Set(issues)];
}

export function buildAbReport(input: {
  tasks: TaskPack[];
  samples: AbArmSample[];
  provider: string;
  model: string;
  repeat: number;
  maxCalls: number;
  caseTimeoutMs: number;
  agentMode: AgentMode;
  mode: 'online' | 'replay-smoke';
  arms?: AbArmId[];
  ablationFlags?: ScaffoldAblationFlags;
  maxTokens?: number;
  now?: Date;
}): AbCompareReport {
  const selectedArms = input.arms ?? ['mainloop', 'reference'];
  const sumBy = (id: AbArmId) => summarizeAbArm(input.samples.filter((s) => s.arm === id));
  const a = sumBy('mainloop');
  const b = sumBy('reference');
  const issues = comparableIssues({ ...input, arms: selectedArms });
  const pairDiff = (lhs: AbArmSummary, rhs: AbArmSummary) => ({
    passRate: round4(rhs.passRate - lhs.passRate),
    avgModelCalls: round4(rhs.avgModelCalls - lhs.avgModelCalls),
    avgTokensInput: round4(rhs.avgTokens.input - lhs.avgTokens.input),
    totalCostUsd: round4(rhs.totalCostUsd - lhs.totalCostUsd),
    avgElapsedMs: round4(rhs.avgElapsedMs - lhs.avgElapsedMs),
  });
  const pairwiseDelta: NonNullable<AbCompareReport['pairwiseDelta']> = {};
  for (const lhs of selectedArms)
    for (const rhs of selectedArms) if (lhs !== rhs) pairwiseDelta[`${rhs}-minus-${lhs}`] = pairDiff(sumBy(lhs), sumBy(rhs));
  return {
    schemaVersion: 1,
    generatedAt: (input.now ?? new Date()).toISOString(),
    mode: input.mode,
    machineChecksOnly: true,
    provider: input.provider,
    model: input.model,
    agentMode: input.agentMode,
    suiteFingerprint: suiteFingerprint(input.tasks, input.repeat, input.maxCalls, input.caseTimeoutMs, input.agentMode),
    suiteConfig: { repeat: input.repeat, maxCalls: input.maxCalls, caseTimeoutMs: input.caseTimeoutMs, agentMode: input.agentMode },
    taskOrder: input.tasks.map((t) => t.id),
    ...(input.arms ? { selectedArms } : {}),
    ...(input.ablationFlags ? { ablationFlags: input.ablationFlags } : {}),
    ...(input.maxTokens ? { sampling: { temperature: 0, maxTokens: input.maxTokens } } : {}),
    arms: {
      mainloop: a,
      reference: b,
      ...(selectedArms.includes('mainloop-enhanced') || input.samples.some((s) => s.arm === 'mainloop-enhanced')
        ? { 'mainloop-enhanced': sumBy('mainloop-enhanced') }
        : {}),
    },
    ...(selectedArms.length > 2 ? { pairwiseDelta } : {}),
    delta: {
      passRate: round4(b.passRate - a.passRate),
      avgModelCalls: round4(b.avgModelCalls - a.avgModelCalls),
      avgTokensInput: round4(b.avgTokens.input - a.avgTokens.input),
      totalCostUsd: round4(b.totalCostUsd - a.totalCostUsd),
      avgElapsedMs: round4(b.avgElapsedMs - a.avgElapsedMs),
    },
    comparable: issues.length === 0,
    issues,
  };
}

export function formatAbSummary(report: AbCompareReport): string {
  const row = (label: string, s: AbArmSummary) =>
    `| ${label} | ${s.passed}/${s.total} (${(s.passRate * 100).toFixed(1)}%) | ${s.avgModelCalls.toFixed(2)} | ${s.avgTokens.input.toFixed(1)} / ${s.avgTokens.cacheRead.toFixed(1)} / ${s.avgTokens.cacheWrite.toFixed(1)} / ${s.avgTokens.output.toFixed(1)} | $${s.totalCostUsd.toFixed(5)} | ${s.avgElapsedMs.toFixed(0)} ms |`;
  const labels: Record<AbArmId, string> = {
    mainloop: 'mainloop (AgentRunner 基线)',
    'mainloop-enhanced': 'mainloop-enhanced (主循环 + 波次新机制)',
    reference: 'reference (ReferenceLoop 极简循环)',
  };
  const armIds: AbArmId[] = report.selectedArms ?? ['mainloop', 'reference'];
  const rows = armIds.map((id) => row(labels[id], report.arms[id]!));
  return [
    `# A/B 同模型循环对比：${armIds.join(' vs ')}`,
    '',
    `- 模式：\`${report.mode}\`（判分均为机器检查 \`machineChecksOnly=true\`，回放冒烟结果不代表在线模型成功率）`,
    `- 模型：\`${report.provider}/${report.model}\` · agentMode=\`${report.agentMode}\` · 任务包指纹 \`${report.suiteFingerprint}\``,
    ...(report.sampling
      ? [`- 采样参数（全臂一致）：temperature=\`${report.sampling.temperature}\` · maxTokens=\`${report.sampling.maxTokens}\``]
      : []),
    ...(report.ablationFlags ? [`- 脚手架消融开关：\`${JSON.stringify(report.ablationFlags)}\``] : []),
    `- 可比性：${report.comparable ? '✅ 可比' : `❌ 不可比（${report.issues.join('；')}）`}`,
    '',
    '| 循环臂 | 机器验证通过率 | 平均模型调用轮数 | 平均 token (in / cacheRead / cacheWrite / out) | 总成本 | 平均耗时 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    `> delta（reference − mainloop）：passRate ${report.delta.passRate}，平均调用轮数 ${report.delta.avgModelCalls}，平均输入 token ${report.delta.avgTokensInput}，总成本 $${report.delta.totalCostUsd}，平均耗时 ${report.delta.avgElapsedMs} ms。`,
    '',
  ].join('\n');
}
