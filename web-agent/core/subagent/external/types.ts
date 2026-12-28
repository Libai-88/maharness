// core/subagent/external/types.ts —— 本地外部引擎适配契约（EngineAdapter v1）。
// 这里只描述本机 CLI 引擎的输入输出与可观测面；不涉及远程主机、配对或团队协调。

export type ExternalAgentMode = 'read' | 'review' | 'write';
/** 本地引擎通信协议：jsonl（旧版单行 JSON）或 acp（Agent Client Protocol v1，JSON-RPC over stdio）。 */
export type ExternalAgentProtocol = 'jsonl' | 'acp';

export interface ExternalAgentUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

export interface ExternalAgentRunRequest {
  objective: string;
  mode: ExternalAgentMode;
  workspace: string;
  /** 单次调用覆盖的超时时间；排队时间也计入，避免无限等待。 */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type ExternalAgentFailure =
  | 'timeout'
  | 'cancelled'
  | 'spawn_error'
  | 'nonzero_exit'
  | 'invalid_output'
  | 'rate_limited'
  | 'engine_busy'
  | 'cost_exceeded';

export interface ExternalAgentResult {
  ok: boolean;
  answer?: string;
  failure?: ExternalAgentFailure;
  error?: string;
  exitCode?: number | null;
  externalSessionId?: string;
  usage?: ExternalAgentUsage;
  costStatus: 'reported' | 'unknown';
  durationMs: number;
  cancelled: boolean;
  /** 进入执行前的本地排队耗时（毫秒）。 */
  queueWaitMs?: number;
  /** 限流时引擎建议的最短重试等待（毫秒）。 */
  retryAfterMs?: number;
  /** 实际尝试次数（含自动重试）。 */
  attempts?: number;
  change?: import('./change-types').ExternalAgentChange;
}

export interface ExternalAgentAdapter {
  id: string;
  displayName: string;
  protocol: ExternalAgentProtocol;
  timeoutMs: number;
  allowWrite: boolean;
  run(req: ExternalAgentRunRequest): Promise<ExternalAgentResult>;
}

export interface ExternalAgentConfig {
  id: string;
  displayName?: string;
  enabled?: boolean;
  allowWrite?: boolean;
  /** 通信协议，默认 jsonl；acp 走 Agent Client Protocol v1 JSON-RPC stdio。 */
  protocol?: ExternalAgentProtocol;
  command: string;
  args?: string[];
  timeoutMs?: number;
  /** 同一引擎同时运行的最大进程数（1–8，默认 2）。 */
  maxConcurrency?: number;
  /** 两次启动之间的最小间隔（毫秒，默认 500）。 */
  minIntervalMs?: number;
  /** 命中限流后的冷却时长（毫秒，默认 60000）。 */
  rateLimitCooldownMs?: number;
  /** 等待队列上限（默认 8；0 表示不排队）。 */
  maxQueue?: number;
  /** 是否把上一轮返回的 sessionId 透传给下一轮（默认关闭）。 */
  sessionResume?: boolean;
  /** 可重试失败（限流/非零退出）的最大自动重试次数（0–3，默认 0）。 */
  maxRetries?: number;
  /** 单次调用成本上限（USD，0 表示不限制）；超出时按失败返回。 */
  maxCostUsd?: number;
}

/** 引擎能力矩阵：供 UI/调度按引擎能力选择读、审查、写与续聊。 */
export interface EngineCapabilities {
  read: boolean;
  review: boolean;
  write: boolean;
  resume: boolean;
}

export interface EngineProbeResult {
  ok: boolean;
  engineId: string;
  command: string;
  resolvedPath?: string;
  error?: string;
  durationMs: number;
  checkedAt: number;
}

/** 本地引擎的运行快照，供设置页与 API 观测；不持久化。 */
export interface EngineRuntimeStatus {
  engineId: string;
  enabled: boolean;
  running: number;
  queued: number;
  maxConcurrency: number;
  maxQueue: number;
  minIntervalMs: number;
  rateLimitCooldownMs: number;
  cooldownRemainingMs: number;
  nextStartInMs: number;
  lastFailure?: ExternalAgentFailure;
  lastFailureAt?: number;
  lastDurationMs?: number;
}

/** EngineAdapter v1：在既有外部代理契约上补探测、并发治理与观测。 */
export interface EngineAdapter extends ExternalAgentAdapter {
  readonly engineVersion: 1;
  readonly maxConcurrency: number;
  readonly sessionResume: boolean;
  readonly maxRetries: number;
  readonly maxCostUsd: number;
  capabilities(): EngineCapabilities;
  probe(): Promise<EngineProbeResult>;
  status(): EngineRuntimeStatus;
}
