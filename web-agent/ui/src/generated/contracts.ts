// 生成物，请勿手改。源：contracts/api.ts（node scripts/check-contracts.mjs --write）

/**
 * contracts/api.ts —— 前端与后端的 API 线上形状唯一声明处（ADR 0009）
 *
 * 硬约束：本文件**只允许**包含类型与常量，不得 import 任何模块。
 * 原因：`ui/src/generated/contracts.ts` 是它的逐字副本，一旦引入 import，
 * 前端就会被动拖上服务端依赖（node 内置模块、数据库）。
 *
 * 服务端对齐由 `server/tests/contracts.spec.ts` 保底：真实响应样本必须可以赋给这里的类型。
 */

/** 会话行（/api/sessions，含侧栏派生摘要字段）。 */
export interface Session {
  workspace?: string;
  /** 稳定的工作区/项目身份；workspace 是兼容的绝对路径（团队租户为其 .tenants 子目录） */
  workspaceId?: string;
  id: string;
  /** 会话所属租户（默认 default；单用户模式不改变现有行为） */
  tenantId?: string;
  title: string;
  model: string;
  /** model 所属 provider id（发送/恢复时需与 model 匹配） */
  provider: string;
  /** normal / plan / goal：会话级 Agent 模式 */
  mode: string;
  /** minimal / standard / full：用户可见的 Agent 预设；缺省 standard */
  agentMode?: 'minimal' | 'standard' | 'full';
  /** 计划模式进度：0 未提出 / 1 待确认 / 2 已确认 */
  planPending: number;
  /** 当前接管角色（handoff）：空 = 主代理 */
  role?: string;
  archived: number;
  pinned: number;
  createdAt: number;
  updatedAt: number;
  /** 侧栏摘要：最后一句"真正说出口的话"及其角色（服务端派生，非 sessions 列） */
  lastMsg?: string;
  lastRole?: 'user' | 'assistant';
  /** 分叉来源父会话 id（无 parent 表示根会话） */
  parentSessionId?: string;
  /** 同一分支家族共享的根会话 id（根会话为自身 id） */
  branchRootId?: string;
  /** 分叉点在源会话中的锚点消息 id */
  forkMessageId?: string;
  /** 分叉时复制的前缀消息数（可见非 system 消息计数） */
  forkIndex?: number;
}

export interface SessionLineageNode {
  id: string;
  title: string;
  parentSessionId?: string;
  branchRootId?: string;
  forkIndex?: number;
  messageCount: number;
  updatedAt: number;
  archived: number;
  isCurrent: boolean;
  children: SessionLineageNode[];
}

export interface SessionBranchVersionOption {
  sessionId: string;
  title: string;
  messageId: string;
  preview: string;
  isCurrent: boolean;
}

export interface SessionBranchVersionGroup {
  /** 0-based 用户消息序号 */
  userIndex: number;
  currentMessageId: string;
  options: SessionBranchVersionOption[];
}

export interface SessionLineageResponse {
  rootId: string;
  currentId: string;
  tree: SessionLineageNode;
  versions: SessionBranchVersionGroup[];
}

export interface SessionLineagePatch {
  parentSessionId?: string;
  branchRootId?: string;
  forkMessageId?: string;
  forkIndex?: number;
}

export interface SessionPage {
  sessions: Session[];
  /** 首屏返回真实总数；后续游标页省略，避免重复 COUNT(*)。 */
  total?: number;
  /** 兼容旧 offset 客户端；新接口以 nextCursor 为准。 */
  nextOffset?: number;
  nextCursor?: string | null;
  hasMore: boolean;
}

/** 会话分叉：不传 messageId 复制整段对话；传 messageId 默认复制到该条可见消息（含），boundary=before 复制到它之前。 */
export interface SessionForkRequest {
  messageId?: string;
  /** through（默认）包含目标消息；before 排除目标消息，用于“编辑并重发”建新分支。 */
  boundary?: 'through' | 'before';
  title?: string;
}

export interface SessionForkResponse {
  session: Session;
  messageCount: number;
}

export type SessionExportFormat = 'markdown' | 'json';

export interface SessionExportPayload {
  format: 'maharness.session.v1';
  exportedAt: string;
  session: Session;
  messages: Message[];
}

export interface ToolCallWire {
  id: string;
  type?: string;
  function: { name: string; arguments?: string };
}

export interface TaskVerification {
  status: 'verified' | 'partial' | 'failed';
  objective: string;
  checks: { ok: boolean; reason?: string }[];
  evidence: { source: string; detail: string; traceStepId?: string }[];
}

/** 证据包状态：缺证据不伪装 fresh，输入变化先 stale，必要验证失败 blocked。 */
export type EvidenceStatus = 'fresh' | 'partial' | 'stale' | 'blocked' | 'superseded';
export type EvidenceDisplayTier = 'none' | 'summary' | 'evidence_refs' | 'full_pack';
export type EvidenceRefKind = 'material' | 'artifact' | 'tool' | 'verification' | 'trace' | 'diff' | 'review' | 'run' | 'external_agent';
export type EvidenceRiskTag =
  | 'framework_kernel'
  | 'security_sensitive'
  | 'external_side_effect'
  | 'material_mutation'
  | 'automation_external_trigger'
  | 'external_agent'
  | 'prompt_injection_sensitive'
  | 'generated_large_diff'
  | 'docs_only'
  | 'ui_behavior'
  | 'unknown';

export interface EvidenceReference {
  id: string;
  kind: EvidenceRefKind;
  label: string;
  locator?: string;
  version?: string;
  hash?: string;
  freshness: 'fresh' | 'stale' | 'unknown';
}

export interface EvidenceCheck {
  name: string;
  status: 'passed' | 'failed' | 'partial' | 'skipped' | 'missing';
  required: boolean;
  reason?: string;
}

export interface EvidenceSkippedCheck {
  name: string;
  reason: string;
}

export interface EvidenceOpenRisk {
  code: string;
  summary: string;
  severity: 'low' | 'medium' | 'high' | 'unknown';
  tag?: EvidenceRiskTag;
}

/** 风险接受只记录责任边界，不代表安全放行，也不能覆盖 blocked。 */
export interface EvidenceRiskAcceptance {
  id: string;
  subjectKey: string;
  scope: string;
  remainingRisk: string;
  acceptedBy: string;
  acceptedAt: number;
}

/** 确定性风险画像建议：只做提示，不改变权限、审批或安全边界结论。 */
export interface RiskPolicyHint {
  version: string;
  level: 'low' | 'medium' | 'high' | 'unknown';
  tags: EvidenceRiskTag[];
  reasons: string[];
  evidenceRefs: string[];
  confidence: number;
  recommendedChecks: string[];
  requiredChecks: string[];
  reviewProfile: 'none' | 'targeted' | 'full';
  evidenceDisplayHint: EvidenceDisplayTier;
}

export interface RunEvidencePack {
  id: string;
  version: number;
  runId?: string;
  changeId?: string;
  generatedAt: number;
  status: EvidenceStatus;
  displayTier: EvidenceDisplayTier;
  sourceVersion: string;
  summary: {
    done: string[];
    notDone: string[];
    verified: string[];
    unverified: string[];
  };
  artifacts: EvidenceReference[];
  checks: EvidenceCheck[];
  skippedChecks: EvidenceSkippedCheck[];
  openRisks: EvidenceOpenRisk[];
  riskAcceptances: EvidenceRiskAcceptance[];
  riskHint: RiskPolicyHint;
  sourceEvents: string[];
  evidenceRefs: EvidenceReference[];
  supersededAt?: number;
}

export interface ContextInvalidationWire {
  ref: string;
  code: string;
  reason: string;
}

export interface ContextSnapshotWire {
  runId: string;
  invalidated: ContextInvalidationWire[];
  fresh: boolean;
  signature: string;
}

export interface GoalPlanWire {
  objective: string;
  steps: Array<{ title: string; status: string; note?: string }>;
  completed: boolean;
  current: number;
}

export type GoalClosureStatus = 'verified' | 'partial' | 'blocked' | 'stale';

export interface GoalClosureWire {
  runId: string;
  objective: string;
  status: GoalClosureStatus;
  evidenceStatus: EvidenceStatus;
  evidenceVersion: number;
  context: ContextSnapshotWire;
  plan?: GoalPlanWire;
  unmet: string[];
  risks: EvidenceOpenRisk[];
  nextActions: string[];
  signature: string;
}

/** 会话消息行（/api/sessions/:id/messages）。 */
export interface Message {
  id: string;
  sessionId: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  reasoning?: string;
  tokensIn?: number;
  tokensOut?: number;
  cost?: number;
  createdAt: number;
  /** 原生工具调用（assistant 行）：刷新后工具卡/群成员靠它复原 */
  toolCalls?: ToolCallWire[];
  /** tool 行回填所对应的 tool_call_id（与 assistant.toolCalls[].id 配对） */
  toolCallId?: string;
  /** 一次 run 的关联键（结算回填后才有） */
  traceId?: string;
  taskVerification?: TaskVerification;
  /** 生成式 UI 视图（ViewPayload v1）；前端先校验再渲染，未知形状降级。 */
  view?: unknown;
  /** 用户消息附带的图片（data URL：png/jpeg/webp/gif，单条最多 4 张）。 */
  images?: string[];
}

/** 长会话消息分页响应（带 limit/before 时返回对象；不带参数仍返回旧数组）。 */
export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
  nextCursor: string | null;
  /** 整个会话的真实成本，分页时用来保持侧栏/头部统计不缩水。 */
  totalCost: number;
}

export interface CacheCapabilityOverrideInfo {
  cacheMechanism?: 'automatic' | 'breakpoint' | 'explicit-resource' | 'none';
  cacheMinPrefixTokens?: number;
  cacheReadMultiplier?: number;
  cacheWriteMultipliers?: Partial<Record<'5m' | '30m' | '1h' | '12h', number>>;
  cacheDefaultTtl?: '5m' | '30m' | '1h' | '12h';
  cacheUsageDialect?: string;
  cacheUsagePaths?: string[];
  cacheHintsDisabled?: string[];
}

export interface CacheProfilePreviewInfo {
  profile: {
    family: string;
    mechanism: 'automatic' | 'breakpoint' | 'explicit-resource' | 'none';
    hints: Record<string, unknown>;
    minPrefixTokens: number;
    maxBreakpoints?: number;
    ttlOptions: ('5m' | '30m' | '1h' | '12h')[];
    defaultTtl: '5m' | '30m' | '1h' | '12h';
    pricing: {
      readMultiplier: number;
      writeMultipliers: Partial<Record<'5m' | '30m' | '1h' | '12h', number>>;
      storagePerMTokHour?: number;
      confidence: 'profile' | 'model' | 'unknown';
    };
    usageDialect: string;
    explicitResource?: boolean;
  };
  plan: Record<string, unknown>;
}

export interface CacheHintRouteInfo {
  routeKey: string;
  providerId: string;
  model: string;
  hints: string[];
  expiresAt: number;
  expiresInMs: number;
}

/** 模型能力位（模型行口径：0/1 存储；运行时能力表另用布尔）。 */
export interface ModelCapabilityInfo {
  providerId?: string;
  modelId: string;
  modelKey?: string;
  pricingId?: string;
  contextWindow: number | null;
  maxOutput: number | null;
  vision: number;
  tools: number;
  reasoning: number;
  priceIn: number | null;
  priceOut: number | null;
  enabled: number;
  source: string;
  latencyMs?: number | null;
  privacyTier?: 'local' | 'trusted' | 'external' | null;
  riskLevel?: 'low' | 'medium' | 'high' | null;
  updatedAt?: number;
  cacheProfile?: CacheCapabilityOverrideInfo | null;
  compatProfile?: CompatProfileOverrideInfo | null;
}

/** 模型级供应商兼容画像覆盖（缺省字段由协议/供应商自动推断）。 */
export interface CompatProfileOverrideInfo {
  schemaMode?: 'full' | 'portable' | 'minimal';
  toolNameMaxLength?: number;
  toolDescriptionMaxLength?: number;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  supportsStreamUsage?: boolean;
  supportsTemperature?: boolean;
  supportsReasoningEffort?: boolean;
  responseFormat?: 'json_schema' | 'json_object' | 'none';
  supportsToolChoice?: boolean;
  supportsParallelToolCalls?: boolean;
  supportsStrictSchema?: boolean;
}

export interface ResolvedCompatProfileInfo extends Required<Omit<CompatProfileOverrideInfo, never>> {
  protocol: string;
  source: 'inferred' | 'override';
}

export interface ModelInfo {
  schemaVersion?: number;
  /** provider@model */
  id: string;
  /** 纯 provider id */
  provider: string;
  label: string;
  model: string;
  vision?: boolean;
  tools?: boolean;
  reasoning?: boolean;
  contextWindow?: number;
}

export interface ProviderHealthWire {
  failures: number;
  transientFailures?: number;
  authFailed: boolean;
  lastError: string;
  lastErrorAt: number;
  openedAt?: number;
}

export interface ProviderToolCheck {
  status: 'confirmed' | 'not_confirmed' | 'unknown';
  checkedAt?: number;
  reason?: string;
  streamingToolCalls?: boolean;
  parallelToolCalls?: boolean;
}

/** /api/providers 列表项（密钥永远只给掩码）。 */
export interface ProviderInfo {
  protocolToolCalls?: boolean;
  toolCheck?: ProviderToolCheck;
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  protocol?: string;
  priceIn?: number | null;
  priceOut?: number | null;
  enabled: boolean;
  apiKeyMasked: string;
  hasKey: boolean;
  createdAt: number;
  updatedAt: number;
  models?: ModelCapabilityInfo[];
  health?: ProviderHealthWire;
}

/** 诊断用的模型行：能力位是布尔（与存储行口径不同，别混用）。 */
export interface ProviderDiagnosticModel {
  providerId: string;
  modelId: string;
  modelKey: string;
  pricingId: string;
  contextWindow: number;
  maxOutput: number;
  vision: boolean;
  tools: boolean;
  reasoning: boolean;
  priceIn: number;
  priceOut: number;
  source: string;
  cacheProfile?: CacheCapabilityOverrideInfo | null;
  compatProfile?: CompatProfileOverrideInfo | null;
  effectiveCompatProfile?: ResolvedCompatProfileInfo;
  effectiveCacheProfile?: CacheProfilePreviewInfo;
}

/** /api/providers/:id/diagnose：不含密钥材料的配置诊断。 */
export interface ProviderDiagnostic {
  schemaVersion: number;
  providerId: string;
  protocol: string;
  configured: { baseUrl: boolean; apiKey: boolean; defaultModel: boolean };
  health: ProviderHealthWire | null;
  models: ProviderDiagnosticModel[];
  issues: string[];
}

/** /api/providers/models 拉取结果（含推断能力，用于免手填）。 */
export interface PulledModel {
  id: string;
  providerId?: string;
  modelKey?: string;
  pricingId?: string;
  label?: string;
  contextWindow: number;
  maxOutput: number;
  vision: boolean;
  tools: boolean;
  reasoning: boolean;
  priceIn: number;
  priceOut: number;
  source: string;
}

/** 模型偏好的归一化枚举：auto 交给供应商/模型默认值；none 关闭思考。 */
export type ReasoningEffortChoice = 'auto' | 'none' | 'low' | 'medium' | 'high';

/** 上下文档位：auto=跟随模型窗口；standard≤32K；long≤128K；max=模型窗口；custom=旧版手动 token。 */
export type ContextPreset = 'auto' | 'standard' | 'long' | 'max' | 'custom';

/** /api/events 的推送帧。 */
export interface BusEvent {
  type: string;
  traceId?: string;
  data?: unknown;
  ts: number;
}

/** 自动化结果投递策略：inherit=默认按任务设置（保守汇报）；report=每次汇报；conditional=符合条件才汇报。未知字符串原样保留。 */
export type AutomationDeliveryPolicy = 'inherit' | 'report' | 'conditional';

export type AutomationDeliveryState = 'pending' | 'quiet' | 'report' | 'attention';

export interface AutomationDeliveryProposalWire {
  intent: 'quiet' | 'report';
  reason?: string;
}

export interface AutomationDeliveryReceiptWire {
  id: string;
  tenantId: string;
  automationId: string;
  occurrenceId: string;
  runId: string;
  generation: number;
  policy: string;
  state: AutomationDeliveryState;
  reason?: string;
  decidedBy: 'rule' | 'model' | 'user';
  proposal?: AutomationDeliveryProposalWire;
  decisionUsage?: unknown;
  createdAt: number;
  updatedAt: number;
  readAt?: number;
}

export interface AutomationDeliveryViewWire extends AutomationDeliveryReceiptWire {
  automationName: string;
  sessionId?: string;
  answerPreview?: string;
  unread: boolean;
}

// ---------- 本地外部引擎（单机 Agent Harness）----------

export type LocalEngineFailureWire =
  | 'timeout'
  | 'cancelled'
  | 'spawn_error'
  | 'nonzero_exit'
  | 'invalid_output'
  | 'rate_limited'
  | 'engine_busy'
  | 'cost_exceeded';

export interface LocalEngineStatusWire {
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
  lastFailure?: LocalEngineFailureWire;
  lastFailureAt?: number;
  lastDurationMs?: number;
}

export interface LocalEngineConfigWire {
  id: string;
  displayName: string;
  enabled: boolean;
  allowWrite: boolean;
  /** 通信协议（默认 jsonl；acp 为 Agent Client Protocol v1）。 */
  protocol?: 'jsonl' | 'acp';
  command: string;
  args: string[];
  timeoutMs: number;
  maxConcurrency: number;
  minIntervalMs: number;
  rateLimitCooldownMs: number;
  maxQueue: number;
  sessionResume: boolean;
  maxRetries?: number;
  maxCostUsd?: number;
}

export interface LocalEngineWire extends LocalEngineConfigWire {
  status?: LocalEngineStatusWire;
}

export interface LocalEnginesResponse {
  revision: string;
  engines: LocalEngineWire[];
  errors: string[];
  enabled: number;
  writable: number;
}

export interface LocalEngineSaveResponse {
  ok: true;
  revision: string;
}

export interface LocalEngineProbeResponse {
  ok: boolean;
  engineId: string;
  command: string;
  resolvedPath?: string;
  error?: string;
  durationMs: number;
  checkedAt: number;
}

// ---------- 通用交互卡片（question / secret / approval）----------

export type CardKindWire = 'question' | 'secret' | 'approval';
export type CardStatusWire =
  | 'pending'
  | 'answered'
  | 'submitted'
  | 'approved'
  | 'rejected'
  | 'executed'
  | 'expired'
  | 'cancelled'
  | 'failed';

export interface CardOptionWire {
  id: string;
  label: string;
  description?: string;
}

export interface CardViewWire {
  id: string;
  kind: CardKindWire;
  status: CardStatusWire;
  title: string;
  body?: string;
  payload: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: string;
  sessionId?: string;
  runId?: string;
  codingSessionId?: string;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
  cardToken?: string;
}

export interface CardListResponse {
  cards: CardViewWire[];
}

export interface CardRespondResponse {
  ok?: boolean;
  duplicate?: boolean;
  error?: string;
  code?: string;
  card?: CardViewWire;
}

export interface CardSecretRequest {
  title: string;
  description?: string;
  secretRef: string;
  sessionId?: string;
  codingSessionId?: string;
}

export interface WorkbenchCardItemWire {
  id: string;
  kind: string;
  status: string;
  title: string;
  sessionId?: string;
  codingSessionId?: string;
  createdAt: number;
  expiresAt: number;
}

export interface WorkbenchCardsWire {
  pending: number;
  expired: number;
  unanswered: number;
  items: WorkbenchCardItemWire[];
}

// ---------- 本地 CodingSession（持久 worktree + 轮次提交 + 审批外发）----------

export type CodingSessionStatusWire = 'active' | 'deleted' | 'failed' | 'merged';
export type CodingRoundStatusWire = 'running' | 'completed' | 'failed' | 'no_changes' | 'rolled_back';
export type CodingActionWire = 'push' | 'pr' | 'delete_branch' | 'merge';

export interface CodingSessionWire {
  id: string;
  tenantId: string;
  workspaceId?: string;
  workspacePath: string;
  title: string;
  branch: string;
  worktreePath: string;
  baseBranch?: string;
  baseSha: string;
  headSha: string;
  status: CodingSessionStatusWire;
  chatSessionId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CodingRoundWire {
  id: string;
  codingSessionId: string;
  tenantId: string;
  agent: string;
  objective: string;
  status: CodingRoundStatusWire;
  baseSha: string;
  headSha?: string;
  commitSha?: string;
  changeId?: string;
  digest?: string;
  summary?: string;
  filesChanged: number;
  error?: string;
  createdAt: number;
  finishedAt?: number;
}

export interface CodingChangeFileWire {
  path: string;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface CodingDiffWire {
  baseSha: string;
  headSha: string;
  branch: string;
  digest: string;
  changeId: string;
  text: string;
  files: CodingChangeFileWire[];
  filesChanged: number;
  dirtyFiles: number;
  truncated: boolean;
}

export interface CodingSessionsResponse {
  sessions: CodingSessionWire[];
}

export interface CodingSessionDetailResponse {
  session: CodingSessionWire;
  rounds: CodingRoundWire[];
}

export interface CodingRoundResponse {
  round: CodingRoundWire;
}

export interface CodingRoundRollbackResponse {
  round: CodingRoundWire;
  rolledBack: string[];
}

export interface CodingDiffResponse {
  session: CodingSessionWire;
  diff: CodingDiffWire;
}

export interface CodingActionResponse {
  cardId: string;
  card: CardViewWire;
}

export interface CodingCleanupResponse {
  ok: boolean;
  session: CodingSessionWire;
}

// ---------- 长期记忆管理面 ----------

export type MemoryFactStatusWire = 'active' | 'expired' | 'revoked';
export type MemoryFactFilterWire = 'all' | MemoryFactStatusWire | 'pinned';
export type MemorySourceWire = 'user' | 'agent' | 'tool' | 'import' | 'system';

export interface MemoryFactWire {
  id: string;
  text: string;
  ts: number;
  source: MemorySourceWire;
  confidence: number;
  expiresAt?: number;
  revokedAt?: number;
  conflictsWith: string[];
  pinned: boolean;
  tenantId: string;
  status: MemoryFactStatusWire;
}

export interface MemoryBlockWire {
  name: string;
  content: string;
  ts: number;
}

export interface MemoryLimitsWire {
  factsPerTenant: number;
  blocksPerTenant: number;
  factTextMax: number;
  blockNameMax: number;
  blockContentMax: number;
}

export interface MemoryStatsWire {
  total: number;
  active: number;
  pinned: number;
  expired: number;
  revoked: number;
  blocks: number;
  limits: MemoryLimitsWire;
}

export interface MemoryListResponse {
  facts: MemoryFactWire[];
  total: number;
  stats: MemoryStatsWire;
}

export interface MemoryFactMutationResponse {
  fact: MemoryFactWire;
  stats: MemoryStatsWire;
}

export interface MemoryDeleteResponse {
  removed: string;
  count: number;
  stats: MemoryStatsWire;
}

export interface MemoryCleanupResponse {
  removed: number;
  ids: string[];
  stats: MemoryStatsWire;
}

export interface MemoryBlocksResponse {
  blocks: MemoryBlockWire[];
  stats: MemoryStatsWire;
}

export interface MemoryBlockSaveResponse {
  block: MemoryBlockWire;
  blocks: MemoryBlockWire[];
  stats: MemoryStatsWire;
}

export interface MemoryBlockDeleteResponse {
  removed: string;
  blockCount: number;
  blocks: MemoryBlockWire[];
  stats: MemoryStatsWire;
}

export interface MemoryExportFactWire {
  id: string;
  text: string;
  ts: number;
  source: MemorySourceWire;
  confidence: number;
  expiresAt?: number;
  revokedAt?: number;
  conflictsWith: string[];
  pinned: boolean;
}

export interface MemoryExportBlockWire {
  name: string;
  content: string;
  ts: number;
}

export interface MemoryExportBundleWire {
  format: 'maharness.memory.bundle';
  version: 1;
  exportedAt: number;
  facts: MemoryExportFactWire[];
  blocks: MemoryExportBlockWire[];
  integrity: { algorithm: 'sha256'; digest: string };
}

export type MemoryImportStrategyWire = 'merge' | 'overwrite' | 'skip';
export type MemoryImportActionWire = 'add' | 'skip' | 'replace' | 'merge_into_existing' | 'add_as_copy';
export type MemoryImportItemKindWire =
  | 'new'
  | 'identical'
  | 'duplicate_text'
  | 'id_conflict'
  | 'new_conflict'
  | 'block_new'
  | 'block_identical'
  | 'block_conflict';

export interface MemoryImportItemWire {
  type: 'fact' | 'block';
  key: string;
  kind: MemoryImportItemKindWire;
  incoming: MemoryExportFactWire | MemoryExportBlockWire;
  existing?: MemoryFactWire | MemoryBlockWire;
  action: MemoryImportActionWire;
  allowedActions: MemoryImportActionWire[];
  reason?: string;
}

export interface MemoryImportCountsWire {
  factsTotal: number;
  blocksTotal: number;
  add: number;
  replace: number;
  merge: number;
  copy: number;
  skip: number;
  conflicts: number;
}

export interface MemoryImportQuotaWire {
  factsBefore: number;
  factsAfter: number;
  factLimit: number;
  blocksBefore: number;
  blocksAfter: number;
  blockLimit: number;
  exceeded: boolean;
}

export interface MemoryImportPlanWire {
  format: string;
  version: number;
  exportedAt: number;
  warnings: string[];
  strategy: MemoryImportStrategyWire;
  items: MemoryImportItemWire[];
  counts: MemoryImportCountsWire;
  quota: MemoryImportQuotaWire;
}

export interface MemoryImportSummaryWire {
  format: string;
  added: number;
  replaced: number;
  merged: number;
  skipped: number;
  blocksAdded: number;
  blocksReplaced: number;
}

export interface MemoryImportResponseWire {
  summary: MemoryImportSummaryWire;
  warnings: string[];
  stats: MemoryStatsWire;
}

export interface MemoryConflictItemWire {
  id: string;
  a: MemoryFactWire;
  b: MemoryFactWire;
}

export interface MemoryConflictListWire {
  conflicts: MemoryConflictItemWire[];
  count: number;
}

export type MemoryConflictActionWire = 'keep_a' | 'keep_b' | 'merge' | 'dismiss';

export interface MemoryConflictResolveResponseWire {
  action: MemoryConflictActionWire;
  a: MemoryFactWire;
  b: MemoryFactWire;
  survivorId?: string;
  retiredId?: string;
  stats: MemoryStatsWire;
}

export type MemoryCandidateStatusWire = 'pending' | 'promoted' | 'rejected' | 'duplicate' | 'expired';
export type MemoryCandidateKindWire = 'preference' | 'constraint' | 'decision' | 'identity' | 'fact' | 'lesson' | 'other';

export interface MemoryCandidateConflictWire {
  factId: string;
  score: number;
  reason: 'negation' | 'antonym' | 'value_mismatch' | 'multi_hop';
  path?: string[];
  hops?: number;
}

export type MemoryExtractorMethodWire = 'rule' | 'llm' | 'rule-fallback';
export type MemoryExtractionModeWire = 'rule' | 'auto' | 'llm';

export interface MemoryCandidateOriginWire {
  sessionId?: string;
  runId?: string;
  messageId?: string;
  excerpt?: string;
}

export interface MemoryCandidateWire {
  id: string;
  tenantId: string;
  text: string;
  normalizedKey: string;
  kind: MemoryCandidateKindWire;
  source: MemorySourceWire;
  confidence: number;
  score: number;
  status: MemoryCandidateStatusWire;
  statusReason?: string;
  createdAt: number;
  updatedAt: number;
  lastSeenAt: number;
  seenCount: number;
  origin: MemoryCandidateOriginWire;
  originFingerprints: string[];
  promotedFactId?: string;
  duplicateOf?: string;
  conflictsWith: MemoryCandidateConflictWire[];
  extractor?: MemoryExtractorMethodWire;
  evidenceQuote?: string;
  extractorModel?: string;
}

export interface MemoryCandidateStatsWire {
  total: number;
  pending: number;
  promoted: number;
  rejected: number;
  duplicate: number;
  expired: number;
  conflicts: number;
}

export interface MemoryCandidateListWire {
  candidates: MemoryCandidateWire[];
  total: number;
  stats: MemoryCandidateStatsWire;
}

export interface MemoryExtractionSummaryWire {
  mode: MemoryExtractionModeWire;
  llmCandidates: number;
  ruleCandidates: number;
  fallbackCandidates: number;
  error?: string;
}

export interface MemoryExtractResultWire {
  created: MemoryCandidateWire[];
  updated: MemoryCandidateWire[];
  skipped: { reason: string; excerpt?: string }[];
  promoted: MemoryPromotionResultWire[];
  counts: { created: number; updated: number; skipped: number; promoted: number; conflicts: number };
  extraction: MemoryExtractionSummaryWire;
}

export interface MemoryBenchmarkCaseResultWire {
  caseId: string;
  expected: number;
  matched: number;
  unexpected: string[];
  passed: boolean;
  fallback: boolean;
}

export interface MemoryBenchmarkReportWire {
  mode: 'rule' | 'llm';
  cases: number;
  expected: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
  noiseRejection: number;
  quoteAnchoring: number;
  fallbacks: number;
  failedCases: MemoryBenchmarkCaseResultWire[];
}

export interface MemoryPromotionResultWire {
  outcome: 'promoted' | 'duplicate' | 'conflict';
  candidate: MemoryCandidateWire;
  factId?: string;
  conflicts: MemoryCandidateConflictWire[];
}

export interface MemoryGovernancePolicyWire {
  autoExtract: boolean;
  autoPromote: boolean;
  extractMode: MemoryExtractionModeWire;
  promoteThreshold: number;
  dedupeThreshold: number;
  conflictThreshold: number;
  staleDays: number;
  lowConfidence: number;
  candidateTtlDays: number;
}

export type ForgetQueueReasonWire = 'stale' | 'low_confidence' | 'expired';
export type ForgetQueueStatusWire = 'pending' | 'kept' | 'forgotten';

export interface MemoryForgetItemWire {
  id: string;
  tenantId: string;
  factId: string;
  factText: string;
  reason: ForgetQueueReasonWire;
  score: number;
  status: ForgetQueueStatusWire;
  createdAt: number;
  updatedAt: number;
  reviewAt: number;
  forgottenAt?: number;
  keptAt?: number;
}

export interface MemoryForgetQueueListWire {
  items: MemoryForgetItemWire[];
  total: number;
  stats: { pending: number; kept: number; forgotten: number };
}

export interface MemoryForgetScanResponseWire {
  items: MemoryForgetItemWire[];
  total: number;
  stats: { pending: number; kept: number; forgotten: number };
  created: number;
  updated: number;
}

export interface MemoryForgetKeepResponseWire {
  item: MemoryForgetItemWire;
  queue: MemoryForgetQueueListWire;
}

export interface MemoryForgetActionResponseWire {
  item: MemoryForgetItemWire;
  fact: MemoryFactWire;
  queue: MemoryForgetQueueListWire;
  stats: MemoryStatsWire;
}

export interface MemoryEmbeddingUsageWire {
  period: string;
  tokens: number;
  calls: number;
  failures: number;
  budgetDenied: number;
  estimatedCostUsd: number;
  lastError?: string;
  updatedAt: number;
}

export interface MemoryEmbeddingBudgetWire {
  tokensUsed: number;
  tokensLimit: number;
  tokensRemaining: number;
  costUsed: number;
  costLimit: number;
  costRemaining: number;
  usedPercent: number;
}

export interface MemoryEmbeddingViewWire {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  apiKeyRef: string;
  apiKeySource: 'vault' | 'env' | 'none';
  timeoutMs: number;
  dimensions: number;
  batchSize: number;
  maxTokensPerMonth: number;
  maxCostPerMonthUsd: number;
  pricePerMillionTokens: number;
  source: 'settings' | 'service' | 'none';
  serviceModel?: string;
  status: 'disabled' | 'unconfigured' | 'ok' | 'near_limit' | 'exceeded';
  usage: MemoryEmbeddingUsageWire;
  budget: MemoryEmbeddingBudgetWire;
}

export interface MemoryEmbeddingTestResultWire {
  ok: boolean;
  latencyMs: number;
  dimensions?: number;
  model: string;
  error?: string;
}

export interface MemoryGovernanceOverviewWire {
  candidates: { items: MemoryCandidateWire[]; total: number; stats: MemoryCandidateStatsWire };
  forget: MemoryForgetQueueListWire;
  embedding: MemoryEmbeddingViewWire;
  policy: MemoryGovernancePolicyWire;
  totals: { pendingCandidates: number; pendingForget: number; conflicts: number };
}

export interface MemoryCandidateAnalyzeResponseWire {
  analyzed: number;
  conflicts: number;
  candidates: MemoryCandidateWire[];
}

export interface MemoryPolicyResponseWire {
  policy: MemoryGovernancePolicyWire;
}

export type MaintenanceBackupKind = 'auto' | 'manual' | 'pre-restore' | 'pre-migration';

export interface MaintenanceBackup {
  name: string;
  kind: MaintenanceBackupKind;
  sizeBytes: number;
  modifiedAt: number;
}

export interface MaintenancePendingRestore {
  backupName: string;
  requestedAt: number;
  safetyBackup: string;
  sha256: string;
  schemaVersion: number;
}

export interface MaintenanceRestoreHistory {
  status: 'applied' | 'failed';
  backupName: string;
  safetyBackup: string | null;
  schemaVersion: number | null;
  sha256: string | null;
  at: number;
  reason?: string;
}

export interface MaintenanceMigrationBackup {
  name: string;
  sizeBytes: number;
  modifiedAt: number;
  hasConfig: boolean;
  hasPlugins: boolean;
}

export interface MaintenanceStorageCategory {
  key: 'database' | 'backups' | 'tenant-backups' | 'migration-backups' | 'other';
  bytes: number;
  files: number;
}

export interface MaintenanceStorageEntry {
  name: string;
  bytes: number;
  files: number;
  directory: boolean;
}

export interface MaintenanceStorageCapacity {
  status: 'ok' | 'warning' | 'critical' | 'unknown';
  totalBytes: number | null;
  freeBytes: number | null;
  freePercent: number | null;
  thresholds: { warningFreePercent: number; criticalFreePercent: number };
}

export interface MaintenanceStorageReport {
  dataDir: string;
  totalBytes: number;
  categories: MaintenanceStorageCategory[];
  topEntries: MaintenanceStorageEntry[];
  disk: MaintenanceStorageCapacity;
}

export interface MaintenanceDatabaseUsage {
  sizeBytes: number;
  walBytes: number;
  pageSize: number;
  pageCount: number;
  freelistCount: number;
  reclaimableBytes: number;
  tables: { name: string; bytes: number }[];
}

export interface MaintenanceMigrationSummary {
  count: number;
  totalBytes: number;
  latest: MaintenanceMigrationBackup | null;
  items: MaintenanceMigrationBackup[];
}

export interface MaintenanceBackupPolicy {
  autoKeep: number;
  manualKeep: number;
  safetyKeep: number;
}

export interface MaintenanceDbStatus {
  schemaVersion: number;
  latestSchemaVersion: number;
  integrityOk: boolean;
  issues: string[];
  backups: MaintenanceBackup[];
  pendingRestore: MaintenancePendingRestore | null;
  lastRestore: MaintenanceRestoreHistory | null;
  restoreHistory: MaintenanceRestoreHistory[];
  migrationBackups: MaintenanceMigrationSummary;
  backupPolicy: MaintenanceBackupPolicy;
  database: MaintenanceDatabaseUsage;
  storage: MaintenanceStorageReport;
}

export interface MaintenanceBackupVerify {
  ok: boolean;
  name: string;
  kind: MaintenanceBackupKind;
  sizeBytes: number;
  modifiedAt: number;
  schemaVersion: number | null;
  issues: string[];
  checksum: string | null;
  tables: number | null;
  sessions: number | null;
  messages: number | null;
}

export interface MaintenanceBackupCreateResponse {
  ok: boolean;
  name: string;
  backup: MaintenanceBackup;
}

export interface MaintenanceRestoreStageResponse {
  ok: boolean;
  pendingRestore: MaintenancePendingRestore;
  backup: MaintenanceBackup;
}

export interface MaintenanceRestoreCancelResponse {
  ok: boolean;
  canceled: boolean;
}

export interface LspServerConfigWire {
  name: string;
  command: string;
  args: string[];
  extensions: string[];
  initializationOptions?: Record<string, unknown>;
}

export interface LspServersResponse {
  revision: string;
  servers: LspServerConfigWire[];
  count: number;
}

export interface LspServerSaveResponse {
  ok: true;
  revision: string;
}

export interface LspServerDeleteResponse {
  ok: true;
  removed: string;
  revision: string;
}

export interface LspPresetWire {
  id: string;
  label: string;
  command: string;
  args: string[];
  extensions: string[];
  installHint: string;
}

export interface LspPresetsResponse {
  presets: LspPresetWire[];
}

export interface LspHandshakeResponse {
  ok: boolean;
  name: string;
  command: string;
  resolvedPath?: string;
  durationMs: number;
  checkedAt: number;
  serverInfo?: { name?: string; version?: string };
  capabilities: string[];
  error?: string;
}
