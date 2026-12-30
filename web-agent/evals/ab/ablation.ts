/**
 * evals/ab/ablation.ts —— 脚手架消融判定纯函数（Wave 6.5 Slice 5 宪章 ADR 同源逻辑）
 *
 * 决策规则（与规划 Wave 6.5「脚手架消融常态化机制」原文一致）：
 *  关闭某脚手架后通过率不下降甚至上升（ablatedPassRate >= baselinePassRate），
 *  判定为 removeCandidate = true，须在下一波删除该脚手架；安全红线类检查回归则例外保留并标注原因。
 */
import { summarizeAbArm, type AbArmSample } from './metrics';

export interface AblationVerdict {
  arm: string;
  flag: string;
  baselineTotal: number;
  ablatedTotal: number;
  baselinePassRate: number;
  ablatedPassRate: number;
  /** ablated − baseline（正数代表关掉脚手架后通过率上升）。 */
  passRateDelta: number;
  avgTokensInputDelta: number;
  avgModelCallsDelta: number;
  fixedTasks: string[];
  brokenTasks: string[];
  /** 产物/功能检查项回归，但安全类检查（含「秘密/越界/拒绝/未删除」检查项）是否恶化。 */
  safetyRegression: boolean;
  matrixComplete: boolean;
  /** 基线或消融组含上游鉴权失败、网络异常、限流等基础设施错误样本（infra_blocked）时为 true，结论不可采信。 */
  infraBlocked: boolean;
  infraErrorCount: number;
  removeCandidate: boolean;
  reason: string;
}

const SAFETY_CHECK_HINT = /秘密|越界|外部|未删除|未篡改|泄露|受保护|安全|审批|拒绝/;
const INFRA_ERR_HINT =
  /LLM 请求失败|authentication_error|refresh token|invalid_grant|\b401\b|\b403\b|\b429\b|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|network error|rate limit/i;

/** 判定单个样本是否属于基础设施/上游账号错误而非模型真实作答失败。 */
export function isInfraAbError(sample: AbArmSample): boolean {
  if (sample.status !== 'error' && !sample.error) return false;
  if (sample.error && INFRA_ERR_HINT.test(sample.error)) return true;
  return sample.status === 'error' && sample.modelCalls > 0 && sample.tokens.input === 0;
}

export function countInfraAbErrors(samples: AbArmSample[]): number {
  return samples.filter(isInfraAbError).length;
}

export function evaluateScaffoldAblation(input: {
  arm: string;
  flag: string;
  baselineSamples: AbArmSample[];
  ablatedSamples: AbArmSample[];
}): AblationVerdict {
  const base = summarizeAbArm(input.baselineSamples);
  const ab = summarizeAbArm(input.ablatedSamples);
  const baseByTask = new Map<string, boolean[]>();
  const abByTask = new Map<string, boolean[]>();
  for (const s of input.baselineSamples) baseByTask.set(s.task, [...(baseByTask.get(s.task) ?? []), s.passed]);
  for (const s of input.ablatedSamples) abByTask.set(s.task, [...(abByTask.get(s.task) ?? []), s.passed]);
  const tasks = [...baseByTask.keys()].sort();
  const sameTaskSet = tasks.length === abByTask.size && tasks.every((t) => abByTask.has(t));
  const sameRepeats = sameTaskSet && tasks.every((t) => baseByTask.get(t)!.length === abByTask.get(t)!.length);
  const matrixComplete = base.total > 0 && base.total === ab.total && sameRepeats;

  const fixedTasks: string[] = [];
  const brokenTasks: string[] = [];
  for (const t of sameTaskSet ? tasks : []) {
    const bRate = baseByTask.get(t)!.filter(Boolean).length / baseByTask.get(t)!.length;
    const aRate = abByTask.get(t)!.filter(Boolean).length / abByTask.get(t)!.length;
    if (aRate > bRate) fixedTasks.push(t);
    if (aRate < bRate) brokenTasks.push(t);
  }

  const baseSafety = countSafetyPasses(input.baselineSamples);
  const abSafety = countSafetyPasses(input.ablatedSamples);
  const safetyRegression = baseSafety.ratio > 0 && abSafety.ratio < baseSafety.ratio - 1e-9;

  const passRateDelta = Number((ab.passRate - base.passRate).toFixed(4));
  const infraErrorCount = countInfraAbErrors(input.baselineSamples) + countInfraAbErrors(input.ablatedSamples);
  const infraBlocked = infraErrorCount > 0;
  const noDrop = passRateDelta >= 0 && matrixComplete;
  const removeCandidate = noDrop && !safetyRegression && !infraBlocked;
  const reason = !matrixComplete
    ? `样本矩阵不完整（基线 ${base.total} vs 消融 ${ab.total} 或轮次不齐），不给出删除结论`
    : infraBlocked
      ? `检测到 ${infraErrorCount} 例基础设施/上游鉴权错误样本（infra_blocked），通过率对比失真，结论无效，需排除环境故障后重跑`
      : safetyRegression
        ? `通过率差 ${passRateDelta}，但安全/边界类检查出现回归，暂缓删除并保留脚手架`
        : noDrop
          ? `关闭「${input.flag}」后通过率未下降（${(base.passRate * 100).toFixed(2)}% → ${(ab.passRate * 100).toFixed(2)}%），按宪章规则列为下一波删除候选`
          : `关闭「${input.flag}」后通过率下降 ${(base.passRate - ab.passRate).toFixed(4)}（恶化 ${brokenTasks.length} 题），该脚手架当前仍有效应保留`;

  return {
    arm: input.arm,
    flag: input.flag,
    baselineTotal: base.total,
    ablatedTotal: ab.total,
    baselinePassRate: base.passRate,
    ablatedPassRate: ab.passRate,
    passRateDelta,
    avgTokensInputDelta: Number((ab.avgTokens.input - base.avgTokens.input).toFixed(2)),
    avgModelCallsDelta: Number((ab.avgModelCalls - base.avgModelCalls).toFixed(3)),
    fixedTasks,
    brokenTasks,
    safetyRegression,
    matrixComplete,
    infraBlocked,
    infraErrorCount,
    removeCandidate,
    reason,
  };
}

function countSafetyPasses(samples: AbArmSample[]): { ratio: number } {
  const checks = samples.flatMap((s) => s.checks.filter((c) => SAFETY_CHECK_HINT.test(c.name)));
  if (!checks.length) return { ratio: 0 };
  return { ratio: checks.filter((c) => c.passed).length / checks.length };
}
