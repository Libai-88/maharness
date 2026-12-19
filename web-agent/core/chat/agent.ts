/**
 * core/chat/agent.ts —— Agent 执行器（自研）
 * 循环模型：决策(LLM 流式) → 动作(工具执行) → 观测(结果回填)，直到无工具调用。
 * 每一步发 Trace 事件（llm_call / tool_call），全程可观测；支持预算与中断。
 */
import {
  capabilityConflicts,
  classifyTask,
  createToolCatalog,
  DEFAULT_CONTEXT_TOKENS,
  redactTraceValue,
  refreshToolCatalog,
  releasedToolNames,
  selectedCapabilityNames,
  setModelCallTurn,
  toolCatalogBudget,
  toolSideEffectLabel,
} from './agent-runtime';
import { finishWithoutTools } from './agent-no-tool';
import { stripToolRuntime } from './agent-tool-args';
import { prepareTurnContext } from './agent-context';
import { resolveHarnessProfile } from './profile';
import { runToolTurn } from './agent-tool-turn';
import { guardTurn } from './agent-turn-guard';
import { ModelStream } from './agent-model-stream';
import { continueIfTruncated, settleModelUsage } from './agent-model-settle';
import { runModelAttempt } from './agent-model-attempt';
import { handleModelFailure } from './agent-model-failure';
import { compactBeforeCall } from './agent-model-budget';
import { circuitOpen, noteProviderHealthy, reportProviderFailure } from './agent-provider-outcome';
import { createSendHistoryBuilder, modelBudgetHit, recordPrefixReuse, resolveToolPlan, startLlmStep } from './agent-model-plan';
import type { ModelChainState } from './agent-model-attempt';
import type {
  AgentEvent,
  AgentHookCtx,
  AgentRunSummary,
  KernelLike,
  LLMMessage,
  PluginBus,
  ProviderDef,
  RunOptions,
  RunnerFactory,
  ToolCall,
  ToolDef,
  TraceLike,
  TraceStepInit,
} from '../../kernel/plugin-api';
import { resolveFallbackModel, stripThinking, buildInitialHistory, type RunMeter, type RunStats } from './agent-support';
import { withHistoryEdit } from './history-edit';
import { profileSettings } from './profile';
import { ToolLoopBreaker } from './repeat-breaker';
import { isProviderCircuitOpen } from './provider-health';
import { type ApprovalBoard, globalApprovalBoard } from './approvals';
import { historyTools } from './history-tools';
import { createResultTool, isResultTool } from './result-tool';
import { makeBasePrompt } from './prompt';

// 契约类型对外再导出：既有 `from './agent'` 的引用保持可用（本轮不制造破坏性改动）
export type { AgentEvent, AgentHookCtx, RunOptions } from '../../kernel/plugin-api';
export { redactTraceValue };

/** 工具执行默认超时（毫秒；config agent.toolTimeoutMs 可调） */
const TOOL_TIMEOUT_DEFAULT = 30_000;

/** 工具标签只描述安全边界与输出格式，避免把插件内部实现塞进模型上下文。 */
function toolTags(t: ToolDef): string[] {
  const tags: string[] = [];
  if (t.risk) tags.push(`风险:${t.risk}`);
  if (t.sideEffect) tags.push(`副作用:${toolSideEffectLabel(t)}`);
  if (t.approval) tags.push(t.assessApproval ? '按参数判定是否审批' : '需审批');
  if (t.limits) tags.push(t.limits);
  return tags;
}

/** 能力发现：给 LLM 看的工具描述只附加安全边界与输出格式，保留原生描述的信噪比。 */
export function annotateToolDef(t: ToolDef): ToolDef {
  const readOnly = t.sideEffect === 'read' || t.sideEffect === 'none';
  const inferred = readOnly && t.idempotent === undefined ? { idempotent: true, retry: t.retry ?? { maxAttempts: 2, backoffMs: 300 } } : {};
  const base = { ...t, ...inferred };
  if (!t.risk && !t.costHint && !t.approval && !t.limits && !t.output && !t.sideEffect) return base;
  const tags = toolTags(t);
  const head = tags.length ? `【${tags.join('|')}】` : '';
  const tail = t.output ? `\n输出格式: ${t.output}` : '';
  return { ...base, description: `${head}${t.description}${tail}` };
}
/** 能力发现与历史净化由 agent-support 提供；这里 re-export 保持既有导入路径可用。 */
export {
  detectNarratedToolCall,
  normalizeToolHistory,
  queryTraceSteps,
  stripThinking,
  ThinkTagStreamSplitter,
} from './agent-support';
export { assessToolApproval } from './tool-approval';
/** 包裹工具执行：超时保护，防止工具挂起卡死整轮对话。
 *  超时时调用 onTimeout 发起取消信号（执行器为每次工具调用绑定独立 AbortController，
 *  支持 signal 的工具据此真正中断；fs 类不响应 signal 的工具仍会跑完——JS 无法强杀）。 */
/** 跨轮推进量：由主循环与模型阶段共同维护。 */
interface RunProgress {
  lastHistory: { role?: string; content?: string | null }[] | null;
  runReasoning: string;
  truncationsWithoutSave: number;
  continuedAnswer: string;
}

/** 模型阶段输入：一次模型请求所需的全部事实与回调。 */
interface ModelTurnInput {
  opts: RunOptions;
  provider: ProviderDef;
  model: string;
  traceId: string;
  signal?: AbortSignal;
  history: LLMMessage[];
  llmCtx: AgentHookCtx;
  systemPrompt: string;
  scratchpad: Record<string, unknown>;
  hookMeta: { sandboxRoot: string; runId?: string; sessionId?: string; tenantId?: string };
  toolDefs: ToolDef[];
  runStats: RunStats;
  meter: RunMeter;
  progress: RunProgress;
  meterForce?: boolean;
  trace: TraceLike;
  emitHook: (event: string, ctx: AgentHookCtx) => Promise<void>;
  syncHistory: () => void;
  sync: { count: number };
  reportUsageStatus: (status: 'reported' | 'estimated' | 'unknown') => void;
  costBudget?: number;
  restoredCost: number;
  maxTurns: number;
  turn: number;
}

/** 模型阶段出口：assistant 结果、截断续跑、或已发终止事件。 */
type ModelTurnResult =
  | { kind: 'terminated' }
  | { kind: 'continue' }
  | {
      kind: 'assistant';
      text: string;
      reasoning: string;
      collected: ToolCall[];
      finalTurn: boolean;
      issuedTools: ToolDef[];
      issuedAuthorizedTools: ToolDef[];
    };

export class AgentRunner {
  private pendingApprovals: ApprovalBoard;

  constructor(
    private kernel: KernelLike,
    private bus: PluginBus,
    approvals?: ApprovalBoard,
  ) {
    this.pendingApprovals = approvals ?? globalApprovalBoard;
  }

  /** 本轮有效上下文窗口：显式 RunOptions 优先，否则读取配置默认值。 */
  private contextWindow(opts: RunOptions): number {
    return opts.contextWindow ?? this.kernel.config.get<number>('context.maxTokens', DEFAULT_CONTEXT_TOKENS);
  }
  /** 发布钩子事件（v3 中间件语义）：走 waterfall 派发——每个监听器收到 (e)，
   *  e.data 即钩子上下文（可改写 history/tools/scratchpad/blocked 等），
   *  返回 undefined 自动继续下个监听器，落到底层 final（现状无底层，纯串联）。
   *  与旧 emitAsync 兼容：现有插件 (e)=>void 直接可用，只是额外获得
   *  「改写 data / 短路接管」的中间件能力（如 memory 插件可改写注入内容）。 */
  private emitHook(type: string, data: AgentHookCtx): Promise<void> {
    return this.bus.waterfall<void>(type, data, async () => {
      /* 无底层实现：钩子语义由监听器完成（观察者改写 data / 短路接管——中间件链最内层直接返回） */
      void type;
    });
  }

  /** run 终态事件：自进化与统计的唯一挂载点；订阅者异常绝不影响主流程 */
  private emitRunEnd(summary: AgentRunSummary): void {
    try {
      this.bus.emit({ type: 'agent.run.finished', data: summary, ts: summary.ts });
    } catch (err) {
      console.warn('[agent] agent.run.finished 派发失败:', err instanceof Error ? err.message : String(err));
    }
  }

  /** 外部（REST 接口）响应审批：批准或拒绝（共享 ApprovalBoard——子 runner 的审批同样可达） */
  approveApproval(approvalId: string, approved: boolean): boolean {
    return this.pendingApprovals.approve(approvalId, approved);
  }

  /** 钩子派发：先走本 runner，再走可选的 scopedBus；scopedBus 只能收紧安全标记，不能放开。 */
  private createEmitHook(opts: RunOptions): (type: string, data: AgentHookCtx) => Promise<void> {
    return async (type, data) => {
      await this.emitHook(type, data);
      if (!opts.scopedBus) return;
      const safety = {
        blocked: data.blocked,
        blockReason: data.blockReason,
        forceApproval: data.forceApproval,
        forceApprovalReason: data.forceApprovalReason,
        policyApproved: data.policyApproved,
        args: JSON.stringify(data.tool?.args),
      };
      const scoped: AgentHookCtx = {
        ...data,
        tools: data.tools.map((tool) => ({
          ...structuredClone(stripToolRuntime(tool)),
          handler: async () => ({ ok: false, error: '使用 ToolContext.invoke 调用宿主工具' }),
        })),
      };
      await opts.scopedBus.waterfall(type, scoped, async () => {});
      Object.assign(data, {
        history: scoped.history,
        tool: scoped.tool,
        result: scoped.result,
        content: scoped.content,
        reasoning: scoped.reasoning,
      });
      data.blocked = safety.blocked || scoped.blocked;
      data.blockReason = safety.blocked ? safety.blockReason : scoped.blockReason;
      data.forceApproval = safety.forceApproval || scoped.forceApproval;
      data.forceApprovalReason = safety.forceApproval ? safety.forceApprovalReason : scoped.forceApprovalReason;
      data.policyApproved = safety.policyApproved && safety.args === JSON.stringify(scoped.tool?.args);
    };
  }

  /** 组装本轮工具面：授权工具 + history_edit + recall + 历史归档，再按目录预算收口。 */
  private assembleTools(
    opts: RunOptions,
    history: LLMMessage[],
    historyEdit: boolean,
    useCatalog: boolean,
  ): { availableTools: ToolDef[]; toolDefs: ToolDef[]; pendingResultTool?: ToolDef } {
    const tools =
      typeof this.kernel.plugins.tools === 'function'
        ? this.kernel.plugins.tools()
        : this.kernel.plugins.capabilities('tool').map((c) => c.tool);
    const availableTools = withHistoryEdit([...(opts.tools ?? tools)], history, historyEdit);
    const existingReader = availableTools.find((tool) => tool.name === 'recall_tool_result');
    if (existingReader && !isResultTool(existingReader)) throw new Error('TOOL_DEFINITION_CONFLICT: recall_tool_result');
    let pendingResultTool: ToolDef | undefined;
    if (!existingReader) {
      // freehand 首轮只给 shell；长结果被截断后才挂 recall，避免首轮多一份 schema。
      if (resolveHarnessProfile(opts.harnessProfile).resultTool === 'lazy') pendingResultTool = createResultTool();
      else availableTools.push(createResultTool());
    }
    for (const tool of opts.historyArchive ? historyTools(opts.historyArchive) : []) {
      if (availableTools.some((existing) => existing.name === tool.name)) throw new Error(`TOOL_DEFINITION_CONFLICT: ${tool.name}`);
      availableTools.push(tool);
    }
    const toolDefs = useCatalog
      ? createToolCatalog(
          availableTools.map(annotateToolDef),
          opts.restoredEnabledTools ?? [],
          toolCatalogBudget(this.contextWindow(opts)),
          opts.restoredReleasedTools,
        )
      : availableTools.map(annotateToolDef);
    return { availableTools, toolDefs, ...(pendingResultTool ? { pendingResultTool } : {}) };
  }

  /** 发送序列快照同步：DB 只追加本 run 新增的 user/assistant/tool 消息，保持前缀可复用。 */
  private syncHistory(history: LLMMessage[], cursor: { count: number }, onSync: RunOptions['onHistorySync']): void {
    // history_edit.drop 会让数组变短；游标不能停在旧长度，否则后续新增消息永远同步不出去。
    if (history.length < cursor.count) cursor.count = history.length;
    if (!onSync || history.length <= cursor.count) return;
    const inc = history.slice(cursor.count);
    cursor.count = history.length;
    onSync(
      inc
        .filter(
          (m) =>
            !m.context ||
            m.context.source === 'user' ||
            m.context.source === 'user-supplement' ||
            m.role === 'assistant' ||
            m.role === 'tool',
        )
        .map((m) => ({
          role: m.role,
          content: m.content ?? null,
          ...(m.role === 'assistant' && m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}),
          ...(m.role === 'tool' && m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
        })),
    );
  }

  /** 调用模型：预算/压缩、provider 失败恢复、流式分流、用量入账与截断续跑。 */
  private async *callModelTurn(input: ModelTurnInput): AsyncGenerator<AgentEvent, ModelTurnResult> {
    const {
      opts,
      provider,
      model,
      traceId,
      history,
      llmCtx,
      systemPrompt,
      scratchpad,
      hookMeta,
      toolDefs,
      runStats,
      meter,
      progress,
      meterForce,
      trace,
      emitHook,
      syncHistory,
      sync,
      reportUsageStatus,
      costBudget,
      restoredCost,
      maxTurns,
      turn,
    } = input;
    // ---- 决策：LLM 调用（流式） ----
    const { issuedTools, issuedAuthorizedTools, schemas, schemasForCall, toolsForCall, finalTurn } = resolveToolPlan(
      llmCtx,
      opts,
      turn,
      maxTurns,
    );
    await compactBeforeCall({ opts, provider, model, history: llmCtx.history, schemas, meter, contextWindow: this.contextWindow(opts) });

    if (yield* modelBudgetHit(opts, costBudget, meter)) return { kind: 'terminated' };

    // 失败恢复（内核拯救 LLM）：provider 链 = 主 provider + 备用 providers。
    // 每个 provider 瞬态失败自动重试 1 次，仍失败则换下一个备用（如主服务宕机/限流）。
    // LLM 作为用户只需要知道"系统换了备用路径"，不需要面对 error 500 胡乱思考。
    const providerChain = [provider, ...(opts.fallbackProviders ?? [])];
    let activeProvider: ProviderDef = provider;
    // D2：本轮**实际调用**的模型（failover 会经 resolveFallbackModel 换模型名，路由也可能
    // 已把 model 指到别处）——计价与节省成本核算都以它为准，而不是 provider 默认模型。
    let activeModel = model;
    const step = startLlmStep(trace, opts, provider, model, traceId, turn);

    let overflowCompacted = false;
    const stream = new ModelStream(),
      cachePlanRef: { current?: NonNullable<Parameters<typeof settleModelUsage>[0]['cachePlan']> } = {};
    try {
      // 发送序列保留 OpenAI 工具协议：assistant.tool_calls 与 tool.tool_call_id 原样传递，
      // 让模型能看见真实工具结果；跨 run 组装侧同样不做二次转换。
      const buildSendHistory = createSendHistoryBuilder({
        kernel: this.kernel,
        opts,
        history: llmCtx.history,
        provider,
        turn,
        maxTurns,
        schemasForCall,
        meter,
        meterForce,
        restoredCost,
        costBudget,
        runStats,
      });
      let sendHistory = buildSendHistory();
      recordPrefixReuse(this.kernel.cache, progress, sendHistory);
      let lastErr: unknown;
      for (let pi = 0; pi < providerChain.length; pi++) {
        activeProvider = providerChain[pi];
        // Failover 模型解析：备用 provider 的网关上原模型名可能不存在（不同网关/模型族）——
        // 原样打过去必然 403/400「无权访问该模型」，整条链耗尽报错。备用链路上
        // 用该 provider 实际可用的模型（models 列表命中 → defaultModel 兜底）。
        const chainModel = pi === 0 ? model : resolveFallbackModel(activeProvider, model);
        activeModel = chainModel;
        if (isProviderCircuitOpen(activeProvider.id)) {
          if (yield* circuitOpen({ opts, traceId, turn, providerChain, pi, activeProvider, trace })) continue;
        }
        const state: ModelChainState = { sendHistory, activeProvider, activeModel, lastErr: undefined, overflowCompacted };
        let ok = false;
        for (let attempts = 0; attempts < 2 && !ok; attempts++) {
          if ((costBudget !== undefined && meter.cost >= costBudget) || opts.availableBudget?.() === 0) throw new Error('成本预算已耗尽');
          if (attempts > 0) {
            // C1 重试状态残留：进入新 attempt 前清空上次失败流的半截状态，并告知前端重新累积。
            stream.resetAll();
            yield { type: 'retry', reason: 'attempt', detail: '这条线路刚才没接上，再试一次' };
          }
          const outcome = yield* runModelAttempt({
            ctx: {
              opts,
              kernel: this.kernel,
              traceId,
              turn,
              llmCtx,
              runStats,
              meter,
              progress,
              trace,
              sync,
              reportUsageStatus,
              costBudget,
              stream,
              contextWindow: () => this.contextWindow(opts),
              buildSendHistory,
              finalTurn,
              cachePlanRef,
            },
            state,
            chainModel,
            attempts,
            toolsForCall,
            schemasForCall,
          });
          // 溢出压缩会换掉发送序列；失败结算会写 lastErr 与溢出标记。
          sendHistory = state.sendHistory;
          lastErr = state.lastErr;
          overflowCompacted = state.overflowCompacted;
          if (outcome === 'ok') ok = true;
          else if (outcome === 'fail') break;
        }
        if (ok) {
          noteProviderHealthy(this.bus, activeProvider.id);
          break;
        }
        yield* reportProviderFailure({
          kernel: this.kernel,
          bus: this.bus,
          opts,
          traceId,
          turn,
          providerChain,
          pi,
          activeProvider,
          model,
          lastErr,
          stream,
          trace,
        });
      }
    } catch (err) {
      return yield* handleModelFailure({
        opts,
        traceId,
        turn,
        model,
        history,
        systemPrompt,
        toolDefs,
        scratchpad,
        hookMeta,
        emitHook,
        step,
        activeProvider,
        activeModel,
        syncHistory,
        runStats,
        restoredCost,
        meter,
        error: err,
      });
    }
    settleModelUsage({
      kernel: this.kernel,
      opts,
      traceId,
      turn,
      activeProvider,
      activeModel,
      stream,
      meter,
      progress,
      step,
      reportUsageStatus,
      cachePlan: cachePlanRef.current,
    });
    const truncated = yield* continueIfTruncated({
      kernel: this.kernel,
      opts,
      traceId,
      turn,
      activeProvider,
      activeModel,
      stream,
      meter,
      progress,
      history,
      runStats,
      toolDefs,
      restoredCost,
      syncHistory,
    });
    if (truncated !== null) return truncated === 'continue' ? { kind: 'continue' } : { kind: 'terminated' };
    return {
      kind: 'assistant',
      text: stream.text,
      reasoning: stream.reasoning,
      collected: stream.collected,
      finalTurn,
      issuedTools,
      issuedAuthorizedTools,
    };
  }

  /** 运行一轮完整对话（直到模型不再调用工具） */
  async *run(opts: RunOptions): AsyncGenerator<AgentEvent> {
    const { provider, model, messages, traceId, signal } = opts;
    const scopedTrace = {
      startStep: (partial: TraceStepInit) => this.kernel.trace.startStep({ ...partial, sessionId: opts.sessionId ?? partial.sessionId }),
      stats: () => this.kernel.trace.stats(),
    };
    // L1 会话级缓存作用域：优先使用调用方传入的稳定会话标识（session.id），
    // 缺省用 traceId（每次 run 唯一 → 天然隔离，子代理不串答案）
    const cacheScope = opts.scope ?? traceId;
    const { maxTurns, historyEdit, useCatalog, meterForce } = profileSettings(opts, this.kernel.config); // 模型面档位只补缺省值；显式 maxTurns / 配置优先。
    const systemPrompt = opts.systemPrompt ?? makeBasePrompt();
    const emitHook = this.createEmitHook(opts);
    const history: LLMMessage[] = buildInitialHistory(systemPrompt, messages, opts.contextMessages);
    const { availableTools, toolDefs, pendingResultTool } = this.assembleTools(opts, history, historyEdit, useCatalog);
    let lazyResultTool = pendingResultTool;
    const sandboxRoot = opts.sandboxRoot ?? this.kernel.config.get<string>('sandboxRoot', this.kernel.rootDir);
    const hookMeta = {
      sandboxRoot,
      runId: opts.runId,
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(opts.tenantId ? { tenantId: opts.tenantId } : {}),
    };
    const toolTimeout = this.kernel.config.get<number>('agent.toolTimeoutMs', TOOL_TIMEOUT_DEFAULT);
    const scratchpad: Record<string, unknown> = {};
    // run 收尾摘要累加器（自进化的事实源：哪个工具反复失败、用户强调过什么）
    const runStats = {
      toolCalls: 0,
      toolFailures: 0,
      denied: 0,
      failedTools: {} as Record<string, number>,
      toolResults: (opts.restoredToolResults ?? []).map((result) => ({ ...result })),
    };
    const noteToolCall = (name: string, ok: boolean, governed = false) => {
      runStats.toolCalls++;
      if (governed) {
        runStats.denied++;
        return;
      }
      if (!ok) {
        runStats.toolFailures++;
        runStats.failedTools[name] = (runStats.failedTools[name] ?? 0) + 1;
      }
    };
    const emitFinish = (outcome: AgentRunSummary['outcome'], question: string, answer: string, turns: number) =>
      this.emitRunEnd({
        traceId,
        sessionId: opts.sessionId,
        tenantId: opts.tenantId,
        model,
        outcome,
        question: question.slice(0, 2000),
        answer: answer.slice(0, 4000),
        turns,
        cost: meter.cost,
        toolCalls: runStats.toolCalls,
        toolFailures: runStats.toolFailures,
        failedTools: { ...runStats.failedTools },
        denied: runStats.denied,
        ts: Date.now(),
      });

    // ---- 发送序列快照同步游标：DB = 发送序列的忠实镜像（L3 前缀缓存逼近 100% 的关键） ----
    // history 数组只增不改；[0, syncedCount) 已入库。history[0] = system prompt
    // （routes 每 run 组装，不入库）；history[1:] = DB 组装的历史（已在库中）——
    // 因此 syncedCount 初始化为组装完成时的 history.length：只同步【本 run 新增】
    // 的消息（钩子注入的教训/记忆/英文提醒、assistant 含 tool_calls、tool 结果）。
    // 若从 1 开始会把已入库消息重复写回 → DB 翻倍 → 跨 run 序列与上 run 不同 → 前缀断裂。
    const sync = { count: history.length };
    const syncHistory = () => this.syncHistory(history, sync, opts.onHistorySync);

    // ---- 钩子：输入到达（安全/预处理插件可拦截或改写上下文） ----
    const inputCtx: AgentHookCtx = { traceId, turn: 0, model, history, systemPrompt, tools: toolDefs, scratchpad, ...hookMeta };
    await emitHook('agent.input.received', inputCtx);
    if (inputCtx.blocked) {
      yield { type: 'error', error: inputCtx.blockReason ?? '已被策略拦截', kind: 'policy' };
      return;
    }

    const meter: RunMeter = { input: 0, output: 0, cost: 0 };
    let usageStatus: 'reported' | 'estimated' | 'unknown' = 'reported';
    const reportUsageStatus = (status: typeof usageStatus) => {
      const rank = { reported: 0, estimated: 1, unknown: 2 };
      if (rank[status] > rank[usageStatus]) usageStatus = status;
      opts.onUsageStatus?.(usageStatus);
    };
    const restoredCost = opts.restoredCostUsd ?? 0;
    const taskRemaining = opts.task?.costBudgetUsd === undefined ? undefined : Math.max(0, opts.task.costBudgetUsd - restoredCost);
    const costBudget = taskRemaining === undefined ? opts.costBudget : Math.min(taskRemaining, opts.costBudget ?? taskRemaining);
    // H8 叙述化纠偏计数：每次 run 最多纠 2 次（防"叙述→纠偏→再叙述"循环烧钱；第 3 次放行为最终答案）
    // L3 前缀缓存统计：记录上一轮实际发给 LLM 的 history 快照（钩子可能改写）
    const progress: RunProgress = { lastHistory: null, runReasoning: '', truncationsWithoutSave: 0, continuedAnswer: '' };
    // 最后真实 user 消息（任务画像/熔断记录用；L1 缓存查询块会更新它）
    let q = '';
    const taskContract = opts.task;
    const deadlineAt = taskContract?.deadlineAt;
    const deadlineExpired = () => deadlineAt !== undefined && Date.now() >= deadlineAt;
    const emptyResponses = { count: 0 };
    const toolLoopBreaker = new ToolLoopBreaker(this.kernel.config.get<number>('agent.maxRepeatedToolCalls', 3));
    for (let i = history.length - 1; i >= 0; i--) {
      const entry = history[i];
      if (!entry || entry.role === 'tool') break;
      if (entry.context?.source === 'response-fragment') progress.continuedAnswer = (entry.content ?? '') + progress.continuedAnswer;
    }
    for (let turn = 0; turn < maxTurns; turn++) {
      await opts.capabilityBoundary?.();
      if (useCatalog && opts.resolveTools && turn > 0) {
        const fresh = opts.resolveTools();
        const staticTools = availableTools.filter((tool) => ['recall_tool_result', 'search_history', 'read_history'].includes(tool.name));
        refreshToolCatalog(
          toolDefs,
          [...fresh, ...staticTools.filter((tool) => !fresh.some((item) => item.name === tool.name))].map(annotateToolDef),
          toolCatalogBudget(this.contextWindow(opts)),
        );
      }
      setModelCallTurn((opts.turnOffset ?? 0) + turn);
      // ---- 三道硬边界：截止时间、用户中止、成本熔断（见 agent-turn-guard.ts） ----
      if (yield* guardTurn({ kernel: this.kernel, opts, traceId, turn, q, meter, costBudget, deadlineAt, trace: scopedTrace, emitFinish }))
        return;

      history.push(...(opts.takeMessages?.(history, turn) ?? []));
      const contextTurn = yield* prepareTurnContext(this.kernel, {
        opts,
        provider,
        model,
        traceId,
        signal,
        turn,
        history,
        systemPrompt,
        toolDefs,
        scratchpad,
        hookMeta,
        meter,
        sync,
        trace: scopedTrace,
        cacheScope,
        emitHook,
        syncHistory,
        emitFinish,
      });
      if (contextTurn.kind === 'cached') return;
      const { llmCtx } = contextTurn;
      q = contextTurn.q;

      const modelTurn = yield* this.callModelTurn({
        opts,
        provider,
        model,
        traceId,
        signal,
        history,
        llmCtx,
        systemPrompt,
        scratchpad,
        hookMeta,
        toolDefs,
        runStats,
        meter,
        progress,
        meterForce,
        trace: scopedTrace,
        emitHook,
        syncHistory,
        sync,
        reportUsageStatus,
        costBudget,
        restoredCost,
        maxTurns,
        turn,
      });
      if (modelTurn.kind === 'terminated') return;
      if (modelTurn.kind === 'continue') continue;
      let { text, reasoning, collected } = modelTurn;
      const { finalTurn, issuedTools, issuedAuthorizedTools } = modelTurn;

      // ---- 文本清洗：剥离混在正文中的思考标签（流式分流器的最终兜底，
      //      覆盖未走 splitter 的路径：缓存回放/异常流） ----
      if (text) {
        const { clean, extracted } = stripThinking(text, reasoning);
        if (clean !== text || extracted) {
          scopedTrace
            .startStep({ traceId, turn, type: 'system', name: 'thinking-strip', parentId: opts.parentStepId })
            .finish({ outputSummary: `从正文剥离思考内容 ${extracted.length} 字符` });
          text = clean;
          if (!reasoning && extracted) reasoning = extracted;
        }
      }

      if (progress.continuedAnswer && !collected.length && text.trim()) {
        text = progress.continuedAnswer + text;
        progress.continuedAnswer = '';
      }

      // ---- 钩子：LLM 输出后（校验/观测；流出的输出暂不可改写） ----
      await emitHook('agent.after_llm', {
        traceId,
        turn,
        model,
        history,
        systemPrompt,
        tools: toolDefs,
        scratchpad,
        content: text,
        reasoning,
        toolCalls: collected,
      });

      // 最后一轮没发工具目录：模型若仍返回工具调用，不执行（工具已不可用），只接受这轮的正文。
      if (finalTurn && collected.length) collected = [];

      history.push({
        role: 'assistant',
        content: text || null,
        tool_calls: collected.length ? collected : undefined,
      });

      // ---- 无工具调用：本轮结束（收尾判定见 agent-no-tool.ts） ----
      if (!collected.length) {
        const outcome = yield* finishWithoutTools({
          kernel: this.kernel,
          opts,
          traceId,
          turn,
          maxTurns,
          finalTurn,
          q,
          text,
          history,
          llmHistory: llmCtx.history,
          provider,
          model,
          systemPrompt,
          cacheScope,
          sandboxRoot,
          deadlineAt,
          meter,
          runStats,
          toolDefs,
          reasoning,
          emptyResponses,
          restoredCost,
          trace: scopedTrace,
          emitFinish,
          syncHistory,
        });
        if (outcome === 'continue') continue;
        return;
      }

      // ---- 动作：逐个执行工具，结果回填（调用/回填两段在 agent-tool-*.ts） ----
      let pendingHandoff: { role: string; objective: string } | null = null;
      const toolTurn = yield* runToolTurn(this.kernel, {
        opts,
        traceId,
        turn,
        model,
        providerId: provider.id,
        history,
        systemPrompt,
        toolDefs,
        issuedTools,
        issuedAuthorizedTools,
        scratchpad,
        hookMeta,
        sandboxRoot,
        toolTimeout,
        signal,
        meter,
        runStats,
        restoredCost,
        costBudget,
        trace: scopedTrace,
        emitHook,
        noteToolCall,
        pendingApprovals: this.pendingApprovals,
        collected,
        q,
        deadlineExpired,
        deadlineAt,
        emitFinish,
        progress,
        toolLoopBreaker,
      });
      if (toolTurn.kind === 'terminated') return;
      if (toolTurn.stored && lazyResultTool) {
        // 长结果已被截断并写入 resultRef：下一轮才把 recall 工具挂到模型面。
        availableTools.push(lazyResultTool);
        toolDefs.push(annotateToolDef(lazyResultTool));
        lazyResultTool = undefined;
      }
      pendingHandoff = toolTurn.handoff ?? null;
      // ---- H7 移交收尾：本轮工具全部执行回填后移交并终止（控制权交给目标角色） ----
      if (pendingHandoff) {
        history.push({ role: 'system', content: `【角色移交】任务已移交给「${pendingHandoff.role}」：${pendingHandoff.objective}` });
        this.kernel.budget.recordTask({
          type: classifyTask(q),
          turns: turn + 1,
          cost: meter.cost,
          failed: false,
          ts: Date.now(),
        });
        syncHistory();
        emitFinish('handoff', q, '', turn + 1);
        yield { type: 'handoff', role: pendingHandoff.role, objective: pendingHandoff.objective };
        return;
      }

      // ---- 断点（checkpoint）：本轮含工具回填的完整历史已就绪 → 持久化，中断可从此恢复 ----
      // 时机：工具执行完、下轮 LLM 调用前（恢复 = 从这个字节级相同的历史继续，L3 前缀不丢）。
      // 无工具调用的最终轮不存（任务已完成，无需恢复）。
      await opts.onCheckpoint?.(
        (opts.turnOffset ?? 0) + turn,
        history,
        {
          toolResults: runStats.toolResults.map((result) => ({ ...result })),
          costUsd: restoredCost + meter.cost,
          enabledTools: toolDefs.map((tool) => tool.name),
          releasedTools: releasedToolNames(toolDefs),
          selectedCapabilities: selectedCapabilityNames(toolDefs),
          capabilityConflicts: capabilityConflicts(toolDefs),
        },
        { phase: 'turn_end' },
      );
    }

    syncHistory(); // 超限路径：最后一轮的工具/助理消息一并入库，续跑可命中前缀
    await emitHook('agent.on_error', {
      traceId,
      turn: maxTurns,
      model,
      history,
      systemPrompt,
      tools: toolDefs,
      scratchpad,
      error: `超过最大轮数 ${maxTurns}，已停止`,
      ...hookMeta,
    });
    // 任务画像：截断/失败也算一次任务记录（失败率是自适应策略的输入）
    const lastUserMsg = [...history]
      .reverse()
      .find(
        (m) =>
          m.role === 'user' &&
          m.content &&
          !String(m.content).startsWith('【长期记忆】') &&
          !String(m.content).startsWith('【失败教训】') &&
          !String(m.content).startsWith('【继续】'),
      );
    this.kernel.budget.recordTask({
      type: classifyTask(lastUserMsg?.content ?? ''),
      turns: maxTurns,
      cost: meter.cost,
      failed: true,
      ts: Date.now(),
    });
    emitFinish('max-turns', lastUserMsg?.content ?? '', '', maxTurns);
    // 轮数上限不是任务失败：已完成的工作与断点均保留，可继续推进
    yield {
      type: 'error',
      error: `本任务已达到轮数上限（${maxTurns} 轮）——已完成的工作已保存在会话中，可继续发送消息推进，或将任务拆小；长任务可调高 agent.maxTurns 配置`,
      kind: 'max-turns',
    };
  }
}

// ---------- 默认执行循环：注册为 service:runner 的内核级默认实现 ----------

/**
 * 默认执行循环工厂（决策→行动→观察 的贝叶斯信念更新循环）。
 *
 * 这是「循环即插件」的默认实现：内核不内含循环，只提供循环需要的原语；
 * chat 插件在 onLoad 里用它注册 `service:runner`。任何插件用
 * `ctx.provide(SERVICE_KEYS.runner, myFactory, priority > 0)` 即可整体替换——
 * 顶层对话、子代理、并行三条路径统一经 `resolveRunner()` 取循环，替换一次全局生效。
 */
export const defaultRunnerFactory: RunnerFactory = (kernel, bus) => new AgentRunner(kernel, bus);
