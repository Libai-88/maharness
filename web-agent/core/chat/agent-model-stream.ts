/**
 * agent-model-stream.ts —— 单次模型调用的流式累加器。
 * 把正文/思考/tool_calls/usage/done 的拼接与 `think` 标签分流从 callModelTurn 里独立出来，
 * 重试与 failover 只需 reset，不再手写五六个局部变量。
 */
import type { CacheFeedback, CacheWriteByTtl, LLMChunk, ToolCall } from '../../kernel/plugin-api';
import { ThinkTagStreamSplitter } from './agent-support';

export type StreamEvent = { type: 'delta' | 'reasoning'; text: string };

export type ModelUsage = {
  input: number;
  output: number;
  cachedInput?: number;
  missInput?: number;
  cacheWrite?: number;
  cacheWriteByTtl?: CacheWriteByTtl;
  cacheFeedback?: CacheFeedback;
  estimated?: boolean;
  incomplete?: boolean;
};

export type DoneChunk = Extract<LLMChunk, { type: 'done' }>;

export class ModelStream {
  text = '';
  reasoning = '';
  collected: ToolCall[] = [];
  usage: ModelUsage | undefined;
  ending: DoneChunk | undefined;
  private splitter = new ThinkTagStreamSplitter();
  private pending: StreamEvent[] = [];

  constructor() {
    this.wire();
  }

  private wire(): void {
    this.splitter.onOut = (t) => {
      if (!t) return;
      this.text += t;
      this.pending.push({ type: 'delta', text: t });
    };
    this.splitter.onThink = (t) => {
      if (!t) return;
      this.reasoning += t;
      this.pending.push({ type: 'reasoning', text: t });
    };
  }

  /** 吃掉一个 chunk，返回本次可下发的增量（正文或思考）。 */
  push(chunk: LLMChunk): StreamEvent[] {
    this.pending = [];
    if (chunk.type === 'delta') this.splitter.push(chunk.text);
    else if (chunk.type === 'reasoning') {
      this.reasoning += chunk.text;
      this.pending.push({ type: 'reasoning', text: chunk.text });
    } else if (chunk.type === 'tool_call') this.collected.push(chunk.toolCall);
    else if (chunk.type === 'done') this.ending = chunk;
    else if (chunk.type === 'usage') {
      this.usage = {
        input: chunk.input,
        output: chunk.output,
        cachedInput: chunk.cachedInput,
        missInput: chunk.missInput,
        cacheWrite: chunk.cacheWrite,
        cacheWriteByTtl: chunk.cacheWriteByTtl,
        cacheFeedback: chunk.cacheFeedback,
        estimated: chunk.estimated,
        incomplete: chunk.incomplete,
      };
    }
    return this.pending;
  }

  /** 流正常结束：冲刷 splitter 里跨 chunk 的残余标签碎片。 */
  flush(): StreamEvent[] {
    this.splitter.end();
    const rest = this.pending;
    this.pending = [];
    return rest;
  }

  /** 清空半截回复（重试/换线路前），保留 ending 供调用方决定。 */
  clearResponse(): void {
    this.text = '';
    this.reasoning = '';
    this.collected = [];
    this.usage = undefined;
    this.pending = [];
    this.restartSplitter();
  }

  /** 连 ending 一起清空：新一次尝试不应看到上一次的 finish_reason。 */
  resetAll(): void {
    this.clearResponse();
    this.ending = undefined;
  }

  private restartSplitter(): void {
    this.splitter = new ThinkTagStreamSplitter();
    this.wire();
  }
}
