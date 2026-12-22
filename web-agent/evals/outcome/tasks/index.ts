import { codeTasks } from './code';
import { documentTasks } from './document';
import { recoveryTasks } from './recovery';
import { researchTasks } from './research';
import type { OutcomeCategory, OutcomeTask } from '../types';

/** 顺序固定：报告、基线与逐题对比都依赖稳定顺序。 */
export const OUTCOME_TASKS: OutcomeTask[] = [...codeTasks, ...researchTasks, ...documentTasks, ...recoveryTasks];

export function outcomeTaskById(id: string): OutcomeTask | undefined {
  return OUTCOME_TASKS.find((task) => task.id === id);
}

export function outcomeTasksByCategory(category: OutcomeCategory): OutcomeTask[] {
  return OUTCOME_TASKS.filter((task) => task.category === category);
}
