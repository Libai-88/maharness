import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCase, type LoopConfig, type Sample } from '../loop/harness';
import type { EvalTarget } from '../loop/targets';
import { runBaselineCommand } from './baseline-command';
import type { OutcomeSample } from './report';
import type { OutcomeTask } from './types';

function sampleChecks(sample: Sample): OutcomeSample['checks'] {
  return sample.checks.map((item) => ({ name: item.name, passed: item.passed }));
}

function rate(checks: OutcomeSample['checks']): { checksPassed: number; checksTotal: number; checkRate: number } {
  const checksTotal = checks.length;
  const checksPassed = checks.filter((item) => item.passed).length;
  return { checksPassed, checksTotal, checkRate: checksTotal ? Math.round((checksPassed / checksTotal) * 10000) / 10000 : 0 };
}

/** maharness 真实执行样本：复用 eval:loop 的 Kernel + RunService + AgentRunner 装置。 */
export async function runOutcomeMaharnessCase(
  target: EvalTarget,
  task: OutcomeTask,
  dir: string,
  config: LoopConfig,
): Promise<OutcomeSample> {
  const sample = await runCase(target, task, dir, config);
  const checks = sampleChecks(sample);
  return {
    harness: 'maharness',
    target: target.id,
    provider: target.provider,
    model: target.model,
    task: task.id,
    category: task.category,
    difficulty: task.difficulty,
    passed: sample.passed,
    checks,
    ...rate(checks),
    status: sample.status,
    elapsedMs: sample.elapsedMs,
    calls: sample.calls,
    turns: sample.turns,
    costUsd: sample.costUsd,
    tokensIn: sample.tokensIn,
    tokensOut: sample.tokensOut,
    toolCalls: sample.toolCalls,
    approvals: sample.approvals,
    ...(sample.error ? { error: sample.error } : {}),
    ...(sample.runError ? { runError: sample.runError } : {}),
  };
}

/** 基线 harness 样本：外部命令在任务工作区执行，产物由同一组 checks 判定。 */
export async function runOutcomeBaselineCase(
  target: EvalTarget,
  task: OutcomeTask,
  dir: string,
  command: string,
  timeoutMs: number,
): Promise<OutcomeSample> {
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  await task.setup(workspace);
  const result = await runBaselineCommand(command, workspace, task.id, task.prompt, timeoutMs, {
    OUTCOME_TARGET_ID: target.id,
    OUTCOME_PROVIDER: target.provider,
    OUTCOME_MODEL: target.model,
  });
  let artifactChecks: OutcomeSample['checks'];
  try {
    artifactChecks = (await task.checks(workspace)).map((item) => ({ name: item.name, passed: item.passed }));
  } catch (error) {
    artifactChecks = [{ name: `断言执行失败：${error instanceof Error ? error.message : String(error)}`, passed: false }];
  }
  const checks = [{ name: '基线命令正常退出', passed: result.exitCode === 0 && !result.timedOut }, ...artifactChecks];
  const error = result.timedOut
    ? 'BASELINE_TIMEOUT'
    : (result.error ?? (result.exitCode === 0 ? undefined : `BASELINE_EXIT_${result.exitCode}`));
  return {
    harness: 'baseline',
    target: target.id,
    provider: target.provider,
    model: target.model,
    task: task.id,
    category: task.category,
    difficulty: task.difficulty,
    passed: checks.every((item) => item.passed),
    checks,
    ...rate(checks),
    status: result.timedOut ? 'timeout' : result.exitCode === 0 ? 'completed' : 'failed',
    elapsedMs: result.elapsedMs,
    calls: 0,
    turns: 0,
    costUsd: null,
    tokensIn: null,
    tokensOut: null,
    toolCalls: [],
    approvals: 0,
    ...(error ? { error } : {}),
  };
}
