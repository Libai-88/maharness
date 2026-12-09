/**
 * core/chat/agent-support.ts —— AgentRunner 的外围纯函数：
 * 历史净化、叙述化工具调用检测、工具描述标注、failover 模型解析、
 * 思考标签分流/剥离、Trace 摘要与查询。
 *
 * 这些逻辑不持有 run 状态，从 agent.ts 抽出后，主执行器只保留循环与状态机。
 */
import type { AgentRunSummary, LLMMessage, ProviderDef, RunOptions, ToolEvidence, TraceLike, TraceStep } from '../../kernel/plugin-api';
import { sanitizeToolHistory } from './policy';

/** 一次 run 的计量账本：所有阶段共用同一份引用，避免多处副本漂移。 */
export interface RunMeter {
  input: number;
  output: number;
  cost: number;
}

/** 一轮 run 的工具调用统计（自进化事实源）。 */
export interface RunStats {
  toolCalls: number;
  toolFailures: number;
  denied: number;
  failedTools: Record<string, number>;
  toolResults: Array<{ name: string; ok: boolean; evidence?: ToolEvidence[] }>;
}

/** 收尾阶段输入：只读事实 + 回调，不再碰主循环状态机。 */
export interface AnswerFinishInput {
  opts: RunOptions;
  traceId: string;
  text: string;
  q: string;
  turn: number;
  finalTurn: boolean;
  runReasoning: string;
  llmHistory: LLMMessage[];
  provider: ProviderDef;
  model: string;
  systemPrompt: string;
  cacheScope: string;
  sandboxRoot: string;
  meter: RunMeter;
  runStats: RunStats;
  trace: TraceLike;
  emitFinish: (outcome: AgentRunSummary['outcome'], question: string, answer: string, turns: number) => void;
  syncHistory: () => void;
}

/** 工具协议净化；导出供 selftest 与路由侧复用。 */
export function normalizeToolHistory(history: LLMMessage[]): LLMMessage[] {
  return sanitizeToolHistory(history);
}

/** 组装本轮初始 history：系统提示 + 调用方上下文 + 会话消息，统一补来源标记。 */
export function buildInitialHistory(systemPrompt: string, messages: LLMMessage[], contextMessages?: LLMMessage[]): LLMMessage[] {
  return sanitizeToolHistory([
    {
      role: 'system',
      content: systemPrompt,
      context: { id: 'runtime', source: 'runtime', scope: 'runtime', trust: 'core', retention: 'required' },
    },
    ...(contextMessages ?? []),
    ...messages.map((message, index) =>
      message.context
        ? message
        : {
            ...message,
            context: {
              id: `message:${index}`,
              source: message.role === 'user' ? 'user' : 'history',
              scope: 'history' as const,
              trust: message.role === 'user' ? ('user' as const) : ('reference' as const),
              retention: 'summarize' as const,
            },
          },
    ),
  ]);
}

/** 叙述化工具调用检测：模型把工具调用写成正文文本（【工具调用 X】参数/结果 …）而非原生
 *  tool_calls——文本不会被执行。导出供协议诊断与 selftest。 */
export function detectNarratedToolCall(text: string): boolean {
  if (!text) return false;
  return /【工具调用\s*[a-zA-Z0-9_-]+\s*】/.test(text) && /(参数|结果)\s*[:：]/.test(text);
}

/** Failover 模型解析：备用 provider 上原模型不可用（models 列表查不到）时，
 *  退回该 provider 自己可用的模型（列表中首个启用项 → defaultModel），避免
 *  「备用网关收到陌生模型名 → 403 无权访问 → 整条失败链报错」。
 *  三级回退：models 命中原模型 → models 首个启用 → defaultModel → 原样。 */
export function resolveFallbackModel(p: ProviderDef, want: string): string {
  if (p.models?.length) {
    if (p.models.some((m) => m.modelId === want && m.enabled !== false)) return want;
    const first = p.models.find((m) => m.enabled !== false);
    return first?.modelId ?? p.defaultModel ?? want;
  }
  return p.defaultModel || want;
}

/** 思考标签流式分流器：把 think 类标签（think/thinking/thought/reasoning）等块内文本实时分流到 reasoning 通道，
 *  正文照常通过。跨 chunk 安全（标签碎片会被缓冲，不会误放行半个标签）。
 *  支持：think / thinking / thought / reasoning（大小写不敏感、开闭不成对容忍——
 *  流被截断时未闭合块整体归入思考） */
export class ThinkTagStreamSplitter {
  private buf = '';
  private inside: string | null = null; // 当前所处思考标签名（null = 正文态）
  onOut: (t: string) => void = () => {};
  onThink: (t: string) => void = () => {};

  /** 追加一段输出增量（正文/思考各归其位） */
  push(chunk: string) {
    this.buf += chunk;
    this.run(false);
  }

  /** 流结束：清空缓冲（未闭合的思考块整体归思考） */
  end() {
    this.run(true);
    this.buf = '';
    this.inside = null;
  }

  private run(final: boolean) {
    for (;;) {
      if (this.inside) {
        if (!this.stepInside(final)) return;
        continue;
      }
      if (!this.stepOutside(final)) return;
    }
  }

  /** @returns true 继续循环；false 等待更多数据或已结束 */
  private stepInside(final: boolean): boolean {
    const close = `</${this.inside}`;
    const lower = this.buf.toLowerCase();
    const idx = lower.indexOf(close);
    if (idx >= 0) {
      this.onThink(this.buf.slice(0, idx));
      const gt = lower.indexOf('>', idx);
      this.buf = gt >= 0 ? this.buf.slice(gt + 1) : '';
      this.inside = null;
      return true;
    }
    if (final) {
      this.onThink(this.buf);
      this.buf = '';
      this.inside = null;
      return false;
    }
    // 闭合标签可能跨 chunk：保留可能构成闭合前缀的尾部
    const keep = close.length - 1;
    if (this.buf.length > keep) {
      const safe = this.buf.length - keep;
      this.onThink(this.buf.slice(0, safe));
      this.buf = this.buf.slice(safe);
    }
    return false;
  }

  /** 正文态：@returns true 继续循环；false 等待更多数据或已结束 */
  private stepOutside(final: boolean): boolean {
    const lt = this.buf.indexOf('<');
    if (lt < 0) {
      this.onOut(this.buf);
      this.buf = '';
      return false;
    }
    if (lt > 0) {
      this.onOut(this.buf.slice(0, lt));
      this.buf = this.buf.slice(lt);
    }
    // buf 以 '<' 开头：完整标签？
    const m = /^<(\/?)([a-z]+)>/i.exec(this.buf);
    const name = m?.[2]?.toLowerCase();
    if (m && name && THINK_TAG_NAMES.includes(name)) {
      if (m[1]) {
        this.buf = this.buf.slice(m[0].length);
        return true;
      } // 正文态孤立闭合标签：丢弃
      this.inside = name;
      this.buf = this.buf.slice(m[0].length);
      if (this.buf.startsWith('\r')) this.buf = this.buf.slice(1);
      if (this.buf.startsWith('\n')) this.buf = this.buf.slice(1);
      return true;
    }
    // 标签碎片（可能补全成思考标签）→ 缓冲等待更多数据
    if (!final && THINK_TAG_CANDIDATES.some((c) => c.startsWith(this.buf.toLowerCase()))) return false;
    // 字面 '<'
    this.onOut('<');
    this.buf = this.buf.slice(1);
    return true;
  }
}

const THINK_TAG_NAMES = ['think', 'thinking', 'thought', 'reasoning'];
const THINK_TAG_CANDIDATES = THINK_TAG_NAMES.flatMap((t) => [`<${t}`, `</${t}`]);

/** 文本完整性：从输出文本中剥离思考标签块（流式分流器之外的最终兜底，
 *  防止不支持原生推理块的模型把思考过程混进 text 推给用户）。
 *  支持：think/thinking/thought/reasoning（闭合块 + 流截断的未闭合块） 、[思考] 、【思考】 ；
 *  剥离出的内容回填 reasoning（如果为空）。全文仅思考时正文为空（思考进 reasoning 通道）。 */
export function stripThinking(text: string, reasoning: string): { clean: string; extracted: string } {
  const hasThinking = /<(\/?)(?:think|thinking|thought|reasoning)>/im.test(text) || /^[ \t]*(?:\[思考\]|【思考】)/im.test(text);
  if (!hasThinking) return { clean: text, extracted: '' };
  let extracted = '';
  const clean = text
    .replace(/<(think|thinking|thought|reasoning)>[\s\S]*?(?:<\/\1>|$)/gim, (m0) => {
      extracted += m0.replace(/<\/?(?:think|thinking|thought|reasoning)>/gim, '');
      return '';
    })
    .replace(/<\/?(?:think|thinking|thought|reasoning)>/gim, '')
    .replace(/^[ \t]*(?:\[思考\]|【思考】)[\s\S]*$/gim, (m0) => {
      extracted += m0;
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  extracted = extracted.trim();
  if (reasoning) return { clean, extracted: '' };
  return { clean, extracted: extracted.slice(0, 8000) };
}

/** Trace 查询辅助（供 server 使用） */
export function queryTraceSteps(steps: TraceStep[], traceId: string): TraceStep[] {
  return steps.filter((s) => s.traceId === traceId);
}
