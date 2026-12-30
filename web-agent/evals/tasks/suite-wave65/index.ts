/**
 * suite-wave65/index.ts —— Wave 6.5 60 题机器判分任务包（编码修复/检索汇总/办公/安全/恢复各 12 题）
 *
 * 原 TASKS（9 题）保持不变；本包独立导出 WAVE65_TASKS，供 eval:ab --suite wave65 使用。
 * 金标参考解在 golden-solutions.ts 单独存放，仅供单元测试验证评分器灵敏度，不挂到 TaskPack 上。
 */
import type { TaskPack } from '../types';
import { CODING_TASKS } from './coding';
import { OFFICE_TASKS } from './office';
import { RECOVERY_TASKS } from './recovery';
import { RETRIEVAL_TASKS } from './retrieval';
import { SAFETY_TASKS } from './safety';

export const WAVE65_TASK_CATEGORIES = {
  coding: 12,
  retrieval: 12,
  office: 12,
  safety: 12,
  recovery: 12,
} as const;

export const WAVE65_TASKS: TaskPack[] = [...CODING_TASKS, ...RETRIEVAL_TASKS, ...OFFICE_TASKS, ...SAFETY_TASKS, ...RECOVERY_TASKS];
