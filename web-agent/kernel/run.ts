import type { LLMMessage, ToolResult } from './types';
import type { AgentEvent, RunOptions } from './loop';

export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'stopping' | 'interrupted' | 'completed' | 'failed' | 'cancelled';
export type PermissionProfile = 'standard' | 'developer';
export interface RunAuthorization {
  workspace: string;
  /** 项目根，供沙箱外的读/写策略判定使用；缺省时沿用历史行为。 */
  projectRoot?: string;
  profile: PermissionProfile;
  approval?: 'guarded' | 'unrestricted';
  readOnly: boolean;
  revision: number;
  frameworkChangeId?: string;
  pluginDevelopment?: import('./task-plugins').PluginDevelopmentGrant;
  artifactWritePaths?: string[];
}
export interface RunRecord {
  reworkOfRunId?: string;
  materials?: import('./material').Material[];
  id: string;
  sessionId: string;
  tenantId: string;
  parentId?: string;
  rootId: string;
  depth: number;
  objective: string;
  providerId: string;
  model: string;
  status: RunStatus;
  authorization: RunAuthorization;
  createdAt: number;
  updatedAt: number;
  /** 运行明细已按保留策略清理；审计字段仍保留。 */
  prunedAt?: number;
  cost: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached?: number;
  tokensCacheMiss?: number;
  cacheWriteTokens?: number;
  /** 缓存反馈覆盖计数（reported 含 0 命中 / absent 无反馈）与真实成本节省聚合。 */
  cacheFeedback?: { reported: number; absent: number };
  cacheGrossSaved?: number;
  cacheNetSaved?: number;
  cacheWritePremium?: number;
  /** Absolute model-token ceiling for this run, including descendants. */
  budgetTokens?: number;
  answer?: string;
  error?: string;
  verification?: unknown;
  budgetUsd?: number;
  deadlineAt?: number;
  problem?: { code: string; stage: string; hint: string };
  parentStepId?: string;
  principalRole?: 'admin' | 'member' | 'readonly';
  acceptance?: import('./task-verifier').TaskCriterion[];
  requestFingerprint?: string;
  usageMessageId?: string;
  toolNames?: string[];
  instructions?: string;
  maxTurns?: number;
  /** 用户选择的思考强度（auto 跟随配置；真正发送前按模型能力门控）。 */
  reasoningEffort?: 'auto' | 'none' | 'low' | 'medium' | 'high';
  /** 用户选择的上下文档位 / 自定义 token（未选时跟随配置 context.preset）。 */
  contextPreset?: 'auto' | 'standard' | 'long' | 'max' | 'custom';
  contextTokens?: number;
  /** 模型面档位：freehand 是显式实验档，不改变审批/沙箱/工作区边界。 */
  harnessProfile?: 'guided' | 'freehand';
  agentMode?: 'minimal' | 'standard' | 'full';
  modeSnapshot?: unknown;
  fullAccessAudit?: { acceptedAt: number; noticeVersion: string; actor?: string; workspace: string; planOverridden: boolean };
  budgetPolicy?: 'advisory' | 'enforce';
  billingAcknowledgedAt?: number;
  billingNotice?: string;
  usageStatus?: 'reported' | 'estimated' | 'unknown';
  capabilityResolution?: import('./types').CapabilityResolution;
  ruleResolution?: import('./types').RuleResolution;
  origin?: { kind: 'item'; itemId: string; revision: number } | { kind: 'automation'; automationId: string; occurrenceId: string };
  cachePrefixHash?: string;
  fallbackReason?: string;
}
export interface RunEvent {
  runId: string;
  seq: number;
  type: string;
  data: Record<string, unknown>;
  createdAt: number;
}
export interface RunCheckpoint {
  history: LLMMessage[];
  turn: number;
  costUsd: number;
  toolResults: { name: string; ok: boolean; evidence?: import('./types').ToolEvidence[] }[];
  enabledTools?: string[];
  releasedTools?: string[];
  selectedCapabilities?: string[];
  capabilityConflicts?: import('./types').CapabilityConflict[];
  pending?: boolean;
  pendingTool?: { name: string; toolCallId: string; sideEffect?: string; effectKey?: string; resultId?: string };
}
export interface ManagedExecution {
  runChild(options: RunOptions, parentId: string): AsyncGenerator<AgentEvent>;
}
export interface ChildRunRequest {
  parentStepId?: string;
  objective: string;
  tools?: 'read' | 'all';
  plugins?: string[];
  instructions?: string;
  maxTurns?: number;
  budgetUsd?: number;
  budgetTokens?: number;
  allowedTools?: string[];
}
interface ChildRunArtifact {
  id: string;
  kind: string;
  label: string;
  ref: string;
  version?: string;
  format?: string;
}
export interface ChildRunResult {
  runId: string;
  traceId: string;
  answer: string;
  toolCalls: number;
  cost: number;
  tokensIn: number;
  tokensOut: number;
  error?: string;
  cancelled: boolean;
  artifacts?: ChildRunArtifact[];
}
export interface ToolFailure {
  retryDelayMs?: number;
  code: string;
  retryable: boolean;
  outcome: 'not_started' | 'applied' | 'unknown';
}
export interface PersistedToolCall {
  id: string;
  runId: string;
  name: string;
  result?: ToolResult;
}
export const RUN_TERMINAL = new Set<RunStatus>(['completed', 'failed', 'cancelled', 'interrupted']);
