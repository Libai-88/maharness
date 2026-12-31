/** ui/src/types.ts 外迁的纯类型声明（Wave 6.6 复杂度治理，打包导出控制导出节点数）。 */
import type { CacheL3Stats, CacheTraceFields } from './cache-types';

type TaskVerificationInfo = import('./generated/contracts').TaskVerification;

interface ProviderForm {
  label: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol?: string;
  priceIn?: string;
  priceOut?: string;
}

interface PersonaInfo {
  id: string;
  name: string;
  content: string;
  enabled: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

interface PluginInfo {
  id: string;
  name: string;
  version: string;
  state: string;
  caps: string[];
  error?: string;
  fixSuggestion?: string;
  essential?: boolean;
  /** F5：true = 位于用户插件目录，受目录监听（保存即热重载）；
   *  false = core/ 内置插件，源码改动需手动重载或重启。 */
  watched?: boolean;
  execution?: { mode: 'process'; memoryMb?: number; timeoutMs?: number };
  circuitBreaker?: { failures: number; openedAt: number };
}

interface PluginDiagnostic {
  id: string;
  kind: 'conflict' | 'load' | 'dependency' | 'rollback';
  message: string;
  suggestion?: string;
}

interface PluginNavItem {
  /** 稳定 key：plugin:<pluginId> */
  key: string;
  pluginId: string;
  pluginName: string;
  label: string;
  icon: string | null;
  order: number;
  mode: 'iframe' | 'panel' | 'module';
  /** iframe → 直接作 src；panel → 取回 { title, html }；module 模式为空 */
  url: string;
  /** module 模式：插件前端模块入口（含内容哈希），动态 import 后调用其 mount(container, host) */
  moduleUrl: string | null;
  /** 页头状态轮询端点（返回 { text, detail?, connected? }）；null = 不展示状态 */
  statusUrl: string | null;
  statusIntervalMs: number;
}

interface SkillInfo {
  name: string;
  description: string;
  source: 'builtin' | 'user' | 'pack' | 'project';
  /** 同名技能被更高优先级来源覆盖时列出被覆盖的来源 */
  shadowed?: string[];
  license?: string;
  version?: string;
  requires?: string[];
  allowedTools?: string[];
  metadata?: Record<string, string>;
  bodyChars?: number;
}

interface SkillProposal {
  id: string;
  name: string;
  description: string;
  reason: string;
  signals: string[];
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: number;
  updatedAt: number;
  seen: number;
  question?: string;
  evidence?: string;
}

interface LockSkill {
  name: string;
  source: string;
  sourceType: string;
  skillPath: string;
  version?: string;
  requires?: string[] | Record<string, string>;
  computedHash?: string;
  installed: boolean;
}

interface LockValidation {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

interface SkillUsageRow {
  indexShown: number;
  reads: number;
  bodyTokens: number;
  lastReadAt?: number;
}

interface TreeEntry {
  name: string;
  type: 'dir' | 'file';
  size: number;
}

interface CommandInfo {
  name: string;
  usage?: string;
  description?: string;
  source: 'builtin' | 'plugin';
}

interface StatsInfo {
  overview: {
    sessions: number;
    messages: number;
    tokensIn: number;
    tokensOut: number;
    cost: number;
    truncations: number;
    cacheHitSteps: number;
  };
  process: {
    steps: number;
    llmCalls: number;
    toolCalls: number;
    tokensIn: number;
    tokensOut: number;
    cost: number;
  };
  context: {
    maxTokens: number;
    /** F：上下文质量监控（context rot 诊断）——进程内近端上下文事件计数与工具面指标 */
    quality: {
      injections: number;
      compactions: number;
      truncations: number;
      modelRoutes: number;
      reasoningHints: number;
      toolDefinitions: number;
      toolDefBytes: number;
    };
    perSession: {
      id: string;
      title: string;
      mode: string;
      messages: number;
      tokensIn: number;
      tokensOut: number;
      cost: number;
      estimatedTokens: number;
      contextBudget: number;
      contextUsage: number;
      truncated: boolean;
      truncations: number;
    }[];
  };
  /** 任务画像（harness 自适应数据源）：类型 → 次数/平均轮数/成本/失败率 */
  taskProfile: { type: string; count: number; avgTurns: number; avgCost: number; failRate: number }[];
  ecosystem?: {
    tenant: { id: string; sessions: number; storageBytes?: number; maxStorageBytes?: number };
    plugins: { total: number; started: number; error: number; watched: number };
    diagnostics: PluginDiagnostic[];
    mcp:
      | {
          name: string;
          type: string;
          state: string;
          tools: number;
          health?: { state: string; failures: number };
          auth?: { state: string };
        }[]
      | null;
  };
  cache: {
    l1Enabled: boolean;
    /** 后端真实生效的 L1 命中阈值（E1：UI 不再硬编码，展示与生效值同源） */
    l1Threshold?: number;
    /** 后端真实生效的 L2 TTL（分钟，同上） */
    l2TtlMin?: number;
    l1: { hits: number; misses: number; rate: number };
    l2: { hits: number; misses: number; rate: number };
    /** L3 双口径：hits/tokens 为本地估算（相邻调用公共前缀）；real* 为 provider usage 确认的真实命中 */
    l3: CacheL3Stats;
    savedCost: number;
    overall: { served: number; total: number; rate: number };
  };
}

interface TraceStep extends CacheTraceFields {
  id: string;
  traceId: string;
  turn: number;
  type: 'llm_call' | 'tool_call' | 'cache_hit' | 'user_msg' | 'system';
  name?: string;
  inputSummary?: string;
  outputSummary?: string;
  durationMs?: number;
  tokensIn?: number;
  tokensOut?: number;
  cost?: number;
  cacheKey?: string;
  cacheLayer?: string;
  tokensCached?: number;
  /** 父步骤 id（span 树）：子代理/并行子任务挂到调用方工具步骤下，可跨 traceId 下钻 */
  parentId?: string;
  pluginId?: string;
  toolVersion?: string;
  sideEffect?: 'none' | 'read' | 'write' | 'external' | 'irreversible';
  sideEffectOutcome?: 'none' | 'not_started' | 'applied' | 'unknown';
  status: 'running' | 'done' | 'error' | 'cancelled';
  error?: string;
  ts: number;
  endTs?: number;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system'; // system = 斜杠命令等系统提示
  content: string;
  reasoning?: string; // 思考过程（推理模型）
  streaming?: boolean;
  tools?: ToolStep[];
  /** 旁白：模型在"决定调工具"的那些轮里说出口的话（多为英文工作日志）。
   *  它不是给用户的答复，所以不混在正文气泡里；但它确实发生过，所以留在演出里
   *  （折叠在气泡上方的"它当时在想/说什么"）。实时与刷新两路由同一规则生成。 */
  narration?: string[];
  /** 用户主动打断（点停止）：画成一条温和的系统条，而不是红色报错 */
  stopped?: boolean;
  /** provider 重试（retry）的正文截断边界：从该偏移起重新累积（挂在消息上，不再用并行 Record） */
  retryFrom?: number;
  /** 同上，作用于 reasoning 区 */
  retryFromReasoning?: number;
  error?: string;
  /** 技术原文（人话文案放 error，原文进 title/控制台） */
  errorRaw?: string;
  usage?: { input: number; output: number };
  cost?: number;
  cached?: boolean; // L1 语义缓存命中（零 LLM 成本直接回答）
  runId?: string;
  requestKey?: string; // 幂等键：失败重试复用
  taskVerification?: TaskVerificationInfo;
  view?: unknown;
  images?: string[];
  sysKind?: 'join';
  /** join 消息中被邀请入群的成员名 */
  member?: string;
  /** 回放折叠后的源行 id：搜索命中中间 assistant 行时用它映射到同一气泡，不参与 API 契约 */
  sourceIds?: string[];
  /** 消息时间戳（微信式时间分隔线用；历史消息映射 createdAt） */
  ts?: number;
}

interface ToolStep {
  /** tool_call_id：start/result 精确配对（同名并发调用不串卡）。实时与重建两路共用。 */
  id?: string;
  name: string;
  args?: unknown;
  summary?: string;
  ok?: boolean;
  status: 'running' | 'done' | 'error';
  /** 执行开始时间戳（前端计时用） */
  startedAt?: number;
  /** 执行耗时（毫秒，onToolResult 结算） */
  durationMs?: number;
  /** 大结果已存入结果存储（recall_tool_result 可零副作用重读） */
  stored?: boolean;
  /** 工具执行返回的结构化观察证据（文件/URL/命令/状态等） */
  evidence?: ToolEvidence[];
  /** 外部内容安全警告（提示注入/敏感信息），仅标注不阻断 */
  warnings?: ToolWarning[];
}

interface ToolEvidence {
  kind: string;
  label: string;
  ref?: string;
  value?: unknown;
}

interface ToolWarning {
  kind: 'prompt-injection' | 'sensitive-data';
  severity: 'low' | 'medium' | 'high';
  label: string;
  preview: string;
}

interface ApprovalItem {
  id: string;
  name: string;
  summary: string;
  /** 所属会话与 run：刷新后放回正确窗口；委派审批据此显示归属 */
  sessionId?: string;
  runId?: string;
  parentRunId?: string;
  approvalSource?: 'subagent' | 'parallel';
  /** 提交时刻（"等了多久"）与自动作废时刻（服务端 10 分钟超时） */
  createdAt?: number;
  expiresAt?: number;
  /** 该次挂起的一次性回答凭据（A6-c）：由 SSE 事件帧或挂起清单下发，回答时回带。
   *  语义是「必须先看见这张卡才能答它」+ 单次有效（重放 403）。 */
  approvalToken?: string;
}

interface CheckpointInfo {
  exists: boolean;
  schemaVersion: number | null;
  turn: number;
  historyMessages: number;
  createdAt: number;
}

interface BridgeInfo {
  ok: boolean;
  connected: boolean;
  dir: string;
  file: string;
  records: { tasks: number; notes: number; projects: number };
  lastSavedAt: string | null;
  lastExternalAt: number;
  mtimeMs: number;
}

export type {
  TaskVerificationInfo,
  ProviderForm,
  PersonaInfo,
  PluginInfo,
  PluginDiagnostic,
  PluginNavItem,
  SkillInfo,
  SkillProposal,
  LockSkill,
  LockValidation,
  SkillUsageRow,
  TreeEntry,
  CommandInfo,
  StatsInfo,
  TraceStep,
  ChatMessage,
  ToolStep,
  ToolEvidence,
  ToolWarning,
  ApprovalItem,
  CheckpointInfo,
  BridgeInfo,
};
