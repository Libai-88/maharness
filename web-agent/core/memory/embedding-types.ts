export interface MemoryEmbeddingConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  apiKeyRef: string;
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
  /** 运行时实际使用的密钥来源：vault=本机加密保管库、env=环境变量、none=未配置。 */
  apiKeySource: 'vault' | 'env' | 'none';
  serviceModel?: string;
  status: 'disabled' | 'unconfigured' | 'ok' | 'near_limit' | 'exceeded';
  usage: MemoryEmbeddingUsage;
  budget: MemoryEmbeddingBudgetView;
}

/** 宿主注入的本机加密保管库访问口；服务器路由把 cards SecretVault 适配到此端口。 */
export interface EmbeddingVaultAccess {
  get(tenantId: string, ref: string): string | undefined;
  has?(tenantId: string, ref: string): boolean;
  set?(tenantId: string, ref: string, value: string): unknown;
  remove?(tenantId: string, ref: string): boolean;
}
