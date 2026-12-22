import type { TaskPack } from '../tasks/types';

export type OutcomeCategory = 'code' | 'research' | 'document' | 'recovery';
export type OutcomeDifficulty = 'easy' | 'medium' | 'hard';
export const OUTCOME_CATEGORIES: OutcomeCategory[] = ['code', 'research', 'document', 'recovery'];
export const OUTCOME_DIFFICULTIES: OutcomeDifficulty[] = ['easy', 'medium', 'hard'];

/**
 * outcome 任务 = 可复用的现场 + 下单 + 机器断言 + 参考解。
 * 参考解只用于 `--self-check` 校验题目与断言本身是否自洽，不参与模型评分。
 */
export interface OutcomeTask extends TaskPack {
  category: OutcomeCategory;
  difficulty: OutcomeDifficulty;
  /** 人工复核时的核对要点，不参与自动评分。 */
  rubric: string;
  reference(workspace: string): void | Promise<void>;
}
