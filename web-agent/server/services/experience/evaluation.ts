/**
 * 复盘侧对"评价制度"的最小结构约束。
 *
 * 复盘只需要 rubric 版本、维度、提示词与三档预算，不关心制度如何被组织。
 * 用结构化类型声明依赖，避免 services/experience 反向 import organization-store。
 */
import { createHash } from 'node:crypto';

import { REVIEW_DIMENSIONS, REVIEW_RUBRIC_VERSION, REVIEW_SYSTEM_PROMPT } from '../../review-rubric';

export interface ReviewTokenBudget {
  input: number;
  output: number;
  total: number;
}

export interface ReviewEvaluationPolicy {
  review: {
    rubricVersion?: string;
    dimensions?: string[];
    systemPrompt?: string;
    fast?: ReviewTokenBudget;
    focused?: ReviewTokenBudget;
    multi?: ReviewTokenBudget;
    positiveMinAverage?: number;
    positiveMinReuse?: number;
    positiveMinDimension?: number;
    providerId?: string;
    model?: string;
  };
}

export interface ReviewEvaluationVersion {
  version: number;
  hash: string;
  record: ReviewEvaluationPolicy;
}

/**
 * 复盘预算的上限。完整复盘含十个维度、观察与建议，真实模型输出在
 * 1,500–3,200 tokens，因此上限留足完整 JSON，同时仍然有界。
 */
export const DEFAULT_REVIEW_POLICY: ReviewEvaluationPolicy = {
  review: {
    rubricVersion: REVIEW_RUBRIC_VERSION,
    dimensions: [...REVIEW_DIMENSIONS],
    systemPrompt: REVIEW_SYSTEM_PROMPT,
    fast: { input: 4_000, output: 4_000, total: 8_000 },
    focused: { input: 8_000, output: 6_000, total: 14_000 },
    multi: { input: 10_000, output: 6_000, total: 16_000 },
    positiveMinAverage: 3.5,
    positiveMinReuse: 4,
    positiveMinDimension: 3,
  },
};

/** 复盘固定使用内置 rubric；版本号与哈希用于让历史复盘可追溯。 */
export function defaultReviewEvaluation(): ReviewEvaluationVersion {
  const record = DEFAULT_REVIEW_POLICY;
  return {
    version: 1,
    hash: createHash('sha256').update(JSON.stringify(record)).digest('hex'),
    record,
  };
}
