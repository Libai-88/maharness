// ui/src/config-types.ts —— 运行时配置视图类型（自 api.ts 拆出，保持模块精简与复杂度基线只降不升）
export interface RoutingTarget {
  value: string;
  label: string;
  vision: boolean;
  tools: boolean;
  reasoning: boolean;
  contextWindow: number;
}

export interface RuntimeConfig {
  revision?: string;
  context: { preset?: import('./types').ContextPreset; maxTokens: number };
  cache: import('./cache-types').RuntimeCacheConfig;
  agent: {
    maxTurns: number;
    reasoningEffort?: import('./types').ReasoningEffortChoice;
    fallbackProviders?: string[];
    modelRouting: Record<string, string>;
    codeModeEnabled?: boolean;
  };
  provider: { circuitBreakerThreshold: number; circuitBreakerResetMs: number };
  routingTargets?: RoutingTarget[];
  taskTypes?: string[];
}
