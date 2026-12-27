export interface MemoryEmbeddingConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  timeoutMs: number;
  dimensions: number;
  batchSize: number;
  maxTokensPerMonth: number;
  maxCostPerMonthUsd: number;
  pricePerMillionTokens: number;
}

export interface MemoryEmbeddingUsage {
  period: string;
  tokens: number;
  calls: number;
  failures: number;
  budgetDenied: number;
  estimatedCostUsd: number;
  lastError?: string;
  updatedAt: number;
}

export interface MemoryEmbeddingBudgetView {
  tokensUsed: number;
  tokensLimit: number;
  tokensRemaining: number;
  costUsed: number;
  costLimit: number;
  costRemaining: number;
  usedPercent: number;
}

export interface MemoryEmbeddingView extends MemoryEmbeddingConfig {
  source: 'settings' | 'service' | 'none';
  serviceModel?: string;
  status: 'disabled' | 'unconfigured' | 'ok' | 'near_limit' | 'exceeded';
  usage: MemoryEmbeddingUsage;
  budget: MemoryEmbeddingBudgetView;
}
