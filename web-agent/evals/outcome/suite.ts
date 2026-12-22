import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Check } from '../tasks/types';
import { OUTCOME_TASKS } from './tasks';
import { OUTCOME_CATEGORIES, OUTCOME_DIFFICULTIES, type OutcomeCategory, type OutcomeTask } from './types';

export const OUTCOME_SUITE_VERSION = 1;
export const MAX_CALLS_RANGE = [4, 200] as const;
export const TIMEOUT_RANGE = [30_000, 900_000] as const;

export interface SuiteSelfCheckResult {
  tasks: number;
  byCategory: Record<OutcomeCategory, number>;
  passed: boolean;
  issues: string[];
  durationMs: number;
}

/** 稳定指纹：题目、类别、预算或提示词变化都会使旧基线不可直接对比。 */
export function suiteFingerprint(tasks: OutcomeTask[] = OUTCOME_TASKS): string {
  const payload = {
    version: OUTCOME_SUITE_VERSION,
    tasks: tasks.map((task) => ({
      id: task.id,
      category: task.category,
      difficulty: task.difficulty,
      maxCalls: task.maxCalls ?? null,
      timeoutMs: task.timeoutMs ?? null,
      plugins: task.plugins ?? [],
      prompt: task.prompt,
    })),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** 静态结构与规模校验：不启动模型，也不修改任务现场。 */
export function validateSuite(tasks: OutcomeTask[] = OUTCOME_TASKS): string[] {
  const issues: string[] = [];
  if (tasks.length < 30 || tasks.length > 50) issues.push(`任务总数 ${tasks.length} 不在 30–50 范围内`);
  const seen = new Set<string>();
  for (const task of tasks) {
    if (!/^[a-z0-9-]+$/.test(task.id)) issues.push(`${task.id}: id 只能是小写字母、数字与连字符`);
    if (seen.has(task.id)) issues.push(`${task.id}: id 重复`);
    seen.add(task.id);
    if (!task.name.trim()) issues.push(`${task.id}: name 为空`);
    if (task.prompt.trim().length < 10) issues.push(`${task.id}: prompt 过短`);
    if (!task.rubric.trim()) issues.push(`${task.id}: 缺少 rubric`);
    if (!OUTCOME_CATEGORIES.includes(task.category)) issues.push(`${task.id}: 未知类别 ${String(task.category)}`);
    if (!OUTCOME_DIFFICULTIES.includes(task.difficulty)) issues.push(`${task.id}: 未知难度 ${String(task.difficulty)}`);
    if (task.maxCalls !== undefined && (task.maxCalls < MAX_CALLS_RANGE[0] || task.maxCalls > MAX_CALLS_RANGE[1]))
      issues.push(`${task.id}: maxCalls 超出允许范围`);
    if (task.timeoutMs !== undefined && (task.timeoutMs < TIMEOUT_RANGE[0] || task.timeoutMs > TIMEOUT_RANGE[1]))
      issues.push(`${task.id}: timeoutMs 超出允许范围`);
    if (typeof task.setup !== 'function' || typeof task.checks !== 'function' || typeof task.reference !== 'function')
      issues.push(`${task.id}: 缺少 setup/checks/reference`);
  }
  for (const category of OUTCOME_CATEGORIES) {
    const count = tasks.filter((task) => task.category === category).length;
    if (count < 6) issues.push(`类别 ${category} 只有 ${count} 题，至少需要 6 题`);
  }
  return issues;
}

export function countByCategory(tasks: OutcomeTask[] = OUTCOME_TASKS): Record<OutcomeCategory, number> {
  const counts = Object.fromEntries(OUTCOME_CATEGORIES.map((category) => [category, 0])) as Record<OutcomeCategory, number>;
  for (const task of tasks) counts[task.category] = (counts[task.category] ?? 0) + 1;
  return counts;
}

async function runChecks(task: OutcomeTask, workspace: string): Promise<Check[]> {
  try {
    return await task.checks(workspace);
  } catch (error) {
    return [{ name: `断言执行失败：${error instanceof Error ? error.message : String(error)}`, passed: false }];
  }
}

/**
 * 每题在临时工作区跑两遍：
 * 1) setup 后直接断言，必须至少有一项未通过（避免空题/白送分）；
 * 2) 应用 reference 后断言，必须全部通过（证明题目可解、断言无矛盾）。
 */
export async function selfCheckSuite(tasks: OutcomeTask[] = OUTCOME_TASKS): Promise<SuiteSelfCheckResult> {
  const started = Date.now();
  const issues = validateSuite(tasks);
  for (const task of tasks) {
    const dir = mkdtempSync(join(tmpdir(), `mh-outcome-${task.id}-`));
    try {
      await task.setup(dir);
      const initial = await runChecks(task, dir);
      if (initial.length === 0) issues.push(`${task.id}: setup 后没有任何断言`);
      else if (initial.every((item) => item.passed)) issues.push(`${task.id}: setup 后断言已全部通过，题目无区分度`);
      if (initial.some((item) => item.name.startsWith('断言执行失败')))
        issues.push(
          `${task.id}: setup 阶段断言抛错 -> ${initial
            .filter((item) => !item.passed)
            .map((item) => item.name)
            .join('；')}`,
        );
      await task.reference(dir);
      const solved = await runChecks(task, dir);
      const failed = solved.filter((item) => !item.passed);
      if (failed.length) issues.push(`${task.id}: 参考解未通过全部断言 -> ${failed.map((item) => item.name).join('；')}`);
    } catch (error) {
      issues.push(`${task.id}: self-check 异常 -> ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  return {
    tasks: tasks.length,
    byCategory: countByCategory(tasks),
    passed: issues.length === 0,
    issues,
    durationMs: Date.now() - started,
  };
}
