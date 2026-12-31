/**
 * core/chat/agent.ts —— Agent 执行器（自研）
 * 循环模型：决策(LLM 流式) → 动作(工具执行) → 观测(结果回填)，直到无工具调用。
 * 每一步发 Trace 事件（llm_call / tool_call），全程可观测；支持预算与中断。
 */
import { DEFAULT_CONTEXT_TOKENS, redactTraceValue } from './agent-runtime';
import { stripToolRuntime } from './agent-tool-args';
import type {
  AgentEvent,
  AgentHookCtx,
  AgentRunSummary,
  KernelLike,
  LLMMessage,
  PluginBus,
  RunOptions,
  RunnerFactory,
} from '../../kernel/plugin-api';
import { type ApprovalBoard, globalApprovalBoard } from './approvals';
import type { AgentRunnerHost } from './agent-model-turn';
import { finishMaxTurnsPhase, prepareAgentRunSession } from './agent-run-session';
import { runTurnLoop } from './agent-run-loop';

// 契约类型对外再导出：既有 `from './agent'` 的引用保持可用（本轮不制造破坏性改动）
export type { AgentEvent, AgentHookCtx, RunOptions } from '../../kernel/plugin-api';
export { redactTraceValue };

export { annotateToolDef } from './agent-run-helpers';
/** 能力发现与历史净化由 agent-support 提供；这里 re-export 保持既有导入路径可用。 */
export {
  detectNarratedToolCall,
  normalizeToolHistory,
  queryTraceSteps,
  stripThinking,
  ThinkTagStreamSplitter,
} from './agent-support';
export { assessToolApproval } from './tool-approval';

export class AgentRunner {
  private pendingApprovals: ApprovalBoard;

  constructor(
    private kernel: KernelLike,
    private bus: PluginBus,
    approvals?: ApprovalBoard,
  ) {
    this.pendingApprovals = approvals ?? globalApprovalBoard;
  }
  private createRunHost(): AgentRunnerHost {
    return {
      kernel: this.kernel,
      bus: this.bus,
      pendingApprovals: this.pendingApprovals,
      contextWindow: (opts) => this.contextWindow(opts),
      createEmitHook: (opts) => this.createEmitHook(opts),
      syncHistory: (history, cursor, onSync) => this.syncHistory(history, cursor, onSync),
      emitRunEnd: (summary) => this.emitRunEnd(summary),
    };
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
  async *run(opts: RunOptions): AsyncGenerator<AgentEvent> {
    const session = yield* prepareAgentRunSession(this.createRunHost(), opts);
    if (!session) return;
    if (yield* runTurnLoop(session)) yield* finishMaxTurnsPhase(session);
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
