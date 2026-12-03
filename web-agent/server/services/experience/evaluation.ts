/**
 * 复盘侧对"评价制度"的最小结构约束。
 *
 * 复盘只需要 rubric 版本、维度、提示词与三档预算，不关心制度如何被组织。
 * 用结构化类型声明依赖，避免 services/experience 反向 import organization-store。
 */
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
  };
}

export interface ReviewEvaluationVersion {
  version: number;
  record: ReviewEvaluationPolicy;
}
