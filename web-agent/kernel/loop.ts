/** kernel/loop.ts —— Agent 执行循环契约：循环形态由实现决定，接口由内核承诺，插件替换 `service:runner` 即可接管。
 * 本文件只放【形状】（类型与常量），行为归默认实现（core/chat/agent.ts）。 */
import type {
  AgentRunSummary,
  KernelLike,
  LLMMessage,
  PluginBus,
  ProviderDef,
  ResponseFormat,
  ToolCall,
  ToolDef,
  ToolResult,
} from './types';
import type { TaskContract } from './task-verifier';
export type { ClassifiedError, ErrorCategory } from './error-policy';
export type { TaskContract, TaskCriterion, TaskVerificationResult } from './task-verifier';

/** 钩子管线运行上下文（agent.* 事件负载）：监听器可改写 history / tools / scratchpad / blocked / tool.args / result 影响流程。 */
export interface AgentHookCtx {
  traceId: string;
  turn: number;
  model: string;
  sessionId?: string;
  tenantId?: string;
  sandboxRoot?: string;
  runId?: string;
  history: LLMMessage[];
  systemPrompt: string; // 信息展示；改 history[0].content 才真正生效
  tools: ToolDef[];
  scratchpad: Record<string, unknown>;
  blocked?: boolean; // 置 true 拦截（agent.input.received / agent.before_tool）
  blockReason?: string;
  /** agent.before_tool：用户策略规则显式放行本次调用（免审批），执行器据此跳过审批门并留痕 */
  policyApproved?: boolean;
  /** agent.before_tool：用户策略规则显式要求审批；即使工具本身声明免审批也必须挂起 */
  forceApproval?: boolean;
  forceApprovalReason?: string;
  tool?: { name: string; args: unknown };
  content?: string; // after_llm：模型输出（观测）
  reasoning?: string;
  toolCalls?: ToolCall[];
  result?: ToolResult; // after_tool：结果（可改写）
  error?: string; // on_error
  reason?: string; // agent.stopped：停止原因（如 'max_turns'）
}

/** 执行循环的逐步事件流（决策→行动→观察 的播报）。可辨识联合：消费方按 type 收窄。 */
export type AgentEvent =
  | { type: 'delta'; text: string }
  | { type: 'reasoning'; text: string }
  /** id = tool_call_id：前端靠它把 start/result 精确配对成同一张卡（同名并发调用不会串卡） */
  | { type: 'tool_start'; id?: string; name: string; args: unknown }
  | {
      type: 'tool_result';
      id?: string;
      name: string;
      summary: string;
      ok: boolean;
      stored?: boolean;
      evidence?: { kind: string; label: string; ref?: string; value?: unknown }[];
      /** 生成式 UI 视图；只到前端/消息表，不进入模型上下文。 */
      view?: unknown;
    }
  | { type: 'approval_required'; approvalId: string; name: string; summary: string; args: unknown }
  /** 交互卡片（question / secret）：等待用户经已认证 UI 响应；payload 绝不含密钥值。 */
  | {
      type: 'card_required';
      cardId: string;
      kind: 'question' | 'secret';
      title: string;
      body?: string;
      payload: unknown;
      expiresAt: number;
    }
  | {
      type: 'assistant_done';
      content: string;
      reasoning: string;
      usage: { input: number; output: number };
      cost: number;
      cached?: boolean /** 该答复来自最后一轮（工具已禁用）：未通过验收时不得算 completed */;
      forcedFinal?: boolean;
    }
  | {
      type: 'task_verified' | 'task_partial' | 'task_failed';
      objective: string;
      checks: { ok: boolean; reason?: string }[];
      evidence?: { source: string; detail: string; traceStepId?: string }[];
    }
  | { type: 'budget_hit'; cost: number; budget: number }
  | { type: 'handoff'; role: string; objective: string }
  /** provider 重试（内层瞬态重试 / 外层换备用）：前端收到应作废当前流式渲染、从零重新累积；reason 区分重试方式。 */
  | { type: 'retry'; reason: 'attempt' | 'failover' | 'narration'; detail?: string }
  /** kind 让前端能区分"用户自己按了停止"与"真出错了"——aborted 不该画成红色报错 */
  | {
      type: 'error';
      error: string;
      code?: string;
      stage?: string;
      kind?:
        | 'aborted'
        | 'budget'
        | 'deadline'
        | 'max-turns'
        | 'policy'
        | 'tool-loop'
        | 'upstream'
        | 'auth'
        | 'parameter'
        | 'business'
        | 'transient';
    };
/** 每次模型请求前生成的尾部临时上下文入参（不写历史/不写 checkpoint/不参与 L1 key）。 */
export interface EphemeralContextInput {
  turn: number;
  history: LLMMessage[];
  activeTools: readonly string[];
}
/** 压缩调用复用主请求前缀所需的上下文；缺省时压缩走 detached 摘要。 */
interface CompactRequestContext {
  systemPrompt: string;
  tools: ToolDef[];
  reasoningEffort?: RunOptions['reasoningEffort'];
  sessionId?: string;
  promptCacheLineage?: string;
}
/** 一次 run 的全部输入（循环实现的入参契约） */
export interface RunOptions {
  /** Runtime capabilities are refreshed only before the next model request. */
  resolveTools?: () => ToolDef[];
  capabilityRevision?: () => number;
  scopedCapabilities?: <T extends import('./types').Capability['kind']>(kind: T) => Extract<import('./types').Capability, { kind: T }>[];
  scopedBus?: PluginBus;
  ruleResolution?: import('./types').RuleResolution;
  capabilityBoundary?: () => Promise<void>;
  runId?: string;
  modelCallsManaged?: boolean;
  toolJournal?: import('./tool-journal').ToolExecutionJournal;
  delegate?: (request: import('./run').ChildRunRequest, signal?: AbortSignal) => Promise<import('./run').ChildRunResult>;
  acquireExecution?: (signal?: AbortSignal) => Promise<() => void>;
  availableBudget?: () => number | undefined;
  historyArchive?: {
    save?(messages: LLMMessage[]): void;
    search(query: string, offset?: number, limit?: number): unknown[];
    read(id: string, offset?: number, limit?: number): import('./tool-journal').ToolResultPage | undefined;
  };
  onModelInput?: (input: {
    callId?: string;
    purpose?: import('./model-call').ModelPurpose;
    diagnostics?: import('./input-diagnostics').InputDiagnostics;
    usage?: { inputTokens: number; window: number; outputReserve: number; outputLimitSource?: 'model' | 'default' };
    turn: number;
    providerId: string;
    model: string;
    messages: LLMMessage[];
    tools: { name: string; description: string; parameters: Record<string, unknown> }[];
  }) => void;
  parentRunId?: string;
  approvalSource?: 'subagent' | 'parallel';
  authorization?: import('./run').RunAuthorization;
  /** Called only at model-call boundaries; returned messages are already durable. */
  takeMessages?: (history: LLMMessage[], turn: number) => LLMMessage[];
  onUsage?: (usage: { input: number; output: number; cost: number }) => void;
  onUsageStatus?: (status: 'reported' | 'estimated' | 'unknown') => void;
  /** 已完成轮次的工具验收证据，跨恢复保留且不从模型文本推断。 */
  restoredToolResults?: { name: string; ok: boolean; evidence?: import('./types').ToolEvidence[] }[];
  /** 本逻辑任务在已完成 checkpoint 轮次的累计费用；不计入本次 run 账单。 */
  restoredCostUsd?: number;
  restoredEnabledTools?: string[];
  restoredReleasedTools?: string[];
  provider: ProviderDef;
  model: string;
  messages: LLMMessage[]; // 会话历史（含最新用户消息）
  /** 稳定上下文（system prompt 之后、历史之前）：同会话必须字节稳定；时钟/persona 等易变内容用 ephemeralContext。 */
  contextMessages?: LLMMessage[];
  /** 每轮追加到发送序列尾部的临时上下文：只进请求副本，不写回 history / checkpoint / onHistorySync。 */
  ephemeralContext?: (ctx: EphemeralContextInput) => LLMMessage[];
  /** @deprecated 会改写历史前部前缀；内置路由已改用 ephemeralContext，仅保留给旧插件兼容。 */
  toolContext?: (activeTools: readonly string[]) => LLMMessage[];
  /** 请求模型返回结构化 JSON；由支持该能力的 Provider 适配器落地。 */
  responseFormat?: ResponseFormat;
  systemPrompt?: string;
  tools?: ToolDef[]; // 覆盖可用工具（如 plan 模式出计划阶段传 []，强制只输出计划）
  traceId: string;
  /** 本次 run 的起点（毫秒时间戳）；meter 用它算已用时间，缺省不显示。 */
  startedAt?: number;
  /** L1 会话级缓存作用域（如 session.id），跨 run 共享会话自产答案；缺省 traceId（子代理天然隔离）。 */
  scope?: string;
  /** 当前会话 ID：透传给工具（ToolContext.sessionId）。 */
  sessionId?: string;
  /** Prompt 缓存谱系 ID：routing key / epoch 只跟谱系走；缺省 sessionId（再缺省 traceId），子代理/分支显式传入。 */
  promptCacheLineage?: string;
  /** 当前租户：透传给工具用于缓存与数据作用域，缺省 default。 */
  tenantId?: string;
  /** 当前 principal 角色（admin/member/readonly），缺省视为本机管理员。 */
  principalRole?: 'admin' | 'member' | 'readonly';
  signal?: AbortSignal;
  maxTurns?: number;
  harnessProfile?: 'guided' | 'freehand'; // 模型面档位：缺省 guided；freehand 只收敛工具面/提示，不改变审批与沙箱。
  /** 备用 provider（主 provider 重试仍失败时依次尝试）。 */
  fallbackProviders?: ProviderDef[];
  /** 父 Trace span id：子任务步骤挂到调用方工具步骤下（由 ToolContext.stepId 传入，支持跨 traceId 下钻）。 */
  parentStepId?: string;
  /** 成本硬上限（美元）：累计 ≥ 该值即熔断新 LLM 调用并保留已完成结果（软边界是 server 成本警告注入）。 */
  costBudget?: number;
  /** 显式验收结果独立于模型回答完成状态；预算和期限仍为执行边界。 */
  task?: TaskContract;
  /** 同一逻辑任务跨 checkpoint 恢复时保持不变，用于副作用执行账本。 */
  executionId?: string;
  /** 本次 run 的沙箱根（租户工作区）；缺省用全局 sandboxRoot。 */
  sandboxRoot?: string;
  /** 恢复后延续逻辑轮数，避免同一轮副作用键发生漂移。 */
  turnOffset?: number;
  /** 本次 run 是恢复执行，maxTurns 已是剩余轮数；只剩 1 轮时也要强制收尾。 */
  resumeRemaining?: boolean;
  /** 持久化副作用账本；pending 表示执行结果未知，必须拒绝自动重放。 */
  effectJournal?: {
    peek?(key: string): { state: 'new' | 'done' | 'pending'; result?: ToolResult };
    claim(key: string): { state: 'new' | 'done' | 'pending'; result?: ToolResult };
    release?(key: string): void;
    complete(key: string, result: ToolResult): void;
  };
  /** 上下文压缩说明（对应 compactFn）：每轮 before_llm 后超 context.maxTokens 时压缩；缺省不在 run 内压缩，由 server 兜底。 */
  contextWindow?: number;
  /** 单轮输出 token 上限（受模型物理 maxOutput 与窗口容量封顶）。 */
  maxTokens?: number;
  /** 归一化思考强度；auto/未设置时不下发，协议适配器按能力忽略。 */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
  /** 压缩回调（contextWindow 为预算依据）：超限即调用返回压缩序列；缺省不在 run 内压缩（由 server 组装侧兜底）。 */
  compactFn?: (
    history: LLMMessage[],
    maxTokens?: number,
    signal?: AbortSignal,
    onUsage?: (usage: { input: number; output: number; cost: number }) => void,
    request?: CompactRequestContext,
  ) => Promise<LLMMessage[]>;
  /** 写类工具首次执行前调用（工作区快照等旁路能力）；失败由调用方吞掉，不阻断工具。 */
  onBeforeMutation?: (turn: number) => void | Promise<void>;
  /** 本轮 checkpoint 落盘前调用（工作区快照 end 清单）；失败不应阻断 checkpoint。 */
  onSnapshotEnd?: (turn: number) => void | Promise<void>;
  /** 断点回调：每轮工具执行完（下轮 LLM 前）触发，携带字节级可恢复完整历史供 resume 续跑，持久化失败不阻断。 */
  onCheckpoint?: (
    turn: number,
    history: LLMMessage[],
    evidence?: {
      toolResults: { name: string; ok: boolean; evidence?: import('./types').ToolEvidence[] }[];
      costUsd: number;
      enabledTools?: string[];
      releasedTools?: string[];
      selectedCapabilities?: string[];
      capabilityConflicts?: import('./types').CapabilityConflict[];
    },
    step?: {
      phase: 'turn_end' | 'tool_pending';
      pendingTool?: { name: string; toolCallId: string; sideEffect?: string; argsPreview?: string; effectKey?: string; resultId?: string };
    },
  ) => void | Promise<void>;
  /** 发送序列快照同步（L3 前缀缓存逼近 100% 的关键）：每次 LLM 调用前，把
   *  实际发送的消息序列中【尚未入库的增量】回调给 server 持久化。
   *  覆盖全部消息类型（含钩子注入的教训/记忆/英文提醒）——DB 成为发送序列的
   *  忠实镜像，跨 run 组装与上 run 序列构成纯追加关系，provider KV 缓存前缀
   *  逐字节延续（注入消息不入库会插在历史中段导致整个历史区前缀断裂）。 */
  onHistorySync?: (messages: { role: string; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string }[]) => void;
}

/** 执行循环实例：run 返回事件流（决策→行动→观察 的逐步播报），approveApproval 响应挂起审批 */
export interface AgentLoop {
  run(opts: RunOptions): AsyncGenerator<AgentEvent>;
  /** 共享审批板的批准/拒绝入口（子循环的审批同样经此可达） */
  approveApproval(approvalId: string, approved: boolean): boolean;
}

/** 执行循环工厂契约：工厂而非单例——子代理/并行需要独立循环实例（独立 traceId/history/scratchpad）。 */
export type RunnerFactory = (kernel: KernelLike, bus: PluginBus) => AgentLoop;

/** 服务键常量：键名是契约的一部分，字符串散落各处会漂移 */
export const SERVICE_KEYS = {
  /** Agent 执行循环工厂（可被插件整体替换） */
  runner: 'service:runner',
  /** 三层缓存（内核内置实现可被接管） */
  cache: 'service:cache',
  /** 可观测性（内核内置实现可被接管） */
  trace: 'service:trace',
  /** 认知资源管理（内核内置实现可被接管） */
  budget: 'service:budget',
  /** Provider 能力、路由、健康与 embedding 的统一网关 */
  providerGateway: 'service:provider-gateway',
} as const;

/** 解析执行循环工厂（`service:runner` 绑定值）：顶层、子代理、并行唯一取用口，替换一次即全局生效； *  无插件提供时返回 undefined，由调用方降级报错而非静默沿用旧实现。 */
export function resolveRunnerFactory(kernel: KernelLike): RunnerFactory | undefined {
  return kernel.plugins.resolveService(SERVICE_KEYS.runner) as RunnerFactory | undefined;
}

/** 造执行循环实例（工厂 + 内核/总线）：无提供者返回 undefined；bus 缺省取内核总线实体。 */
export function makeRunner(kernel: KernelLike, bus?: PluginBus): AgentLoop | undefined {
  const factory = resolveRunnerFactory(kernel);
  if (!factory) return undefined;
  // bus 缺省时取内核总线实体（KernelLike 不声明 bus）：插件侧通常直接传 ctx.bus
  return factory(kernel, bus ?? (kernel as unknown as { bus: PluginBus }).bus);
}

/** 循环结束时的终态摘要（agent.run.finished 事件的负载类型别名，便于实现方引用） */
export type { AgentRunSummary };
