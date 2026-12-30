/**
 * core/chat/openai-stream-parser.ts —— OpenAI 兼容 SSE 流式解析与工具调用分片重组（纯状态机，可离线 fuzz）
 *
 * 容错范围（只修协议与编码传输层，不篡改工具参数内容）：
 *  - `data:` 后多空格/无空格/冒号前空格、`:` 注释心跳、CRLF 跨 chunk、UTF-8 多字节跨 chunk、末尾缺换行与空行；
 *  - 连续 `data:` 无空行分隔，或单条 JSON 被拆成多行 `data:` 的非标准网关行为；
 *  - `tool_calls` 分片 index 缺失/字符串/乱序、不同 id 复用同 index、name 分片与全名重发混合、无 [DONE]/finish_reason 但工具参数完整时的合理收尾。
 */
import { estimateTokens, ModelResponseError, normalizeFinishReason } from './gemini-stream';
import type { LLMChunk, ModelCapability } from '../../kernel/plugin-api';
import { normalizeUsageDetailed, usageChunkFields } from './cache/usage';
import { SseLineDecoder } from './sse-lines';

interface ToolSlot {
  id: string;
  name: string;
  args: string;
  seq: number;
}

export interface OpenAiStreamParserOptions {
  providerId: string;
  usageDialect?: ModelCapability['cacheUsageDialect'];
  usageCustomPaths?: string[];
  estimateInputTokens: () => number;
}

/** 从 SSE 行提取 data 负载：兼容多空格/无空格/冒号前空格；注释心跳与非 data 行返回 null。 */
export function extractSseDataPayload(line: string): string | null {
  const t = line.trim();
  if (!t || t.startsWith(':')) return null;
  const m = /^data\s*:\s?([\s\S]*)$/i.exec(t);
  return m ? (m[1] ?? '').trim() : null;
}

/** 清洗混进 reasoning 字段的 <think>/</think> 标签字面量（保留思考文本本身），支持标签跨 chunk。 */
export class ReasoningTagStripper {
  private tail = '';
  private static readonly TAGS = ['<think>', '</think>', '<thinking>', '</thinking>', '<reasoning>', '</reasoning>'];

  push(text: string, final = false): string {
    const buf = this.tail + text;
    this.tail = '';
    const cleaned = buf.replace(/<\/?(?:think|thinking|reasoning)>/gi, '');
    if (final) return cleaned;
    // 末尾可能是不完整的 <... 标签前缀，暂留到下次拼接
    const lt = cleaned.lastIndexOf('<');
    if (lt >= 0 && cleaned.length - lt <= 12) {
      const suffix = cleaned.slice(lt).toLowerCase();
      if (ReasoningTagStripper.TAGS.some((tag) => tag.startsWith(suffix))) {
        this.tail = cleaned.slice(lt);
        return cleaned.slice(0, lt);
      }
    }
    return cleaned;
  }
}

/** 合并工具调用 name 片段：兼容真分片追加与服务端重发累计全名/完整 name。 */
export function mergeToolName(cur: string, part: string): string {
  if (!part) return cur;
  if (!cur || part === cur || cur.endsWith(part)) return part === cur ? cur : cur || part;
  if (part.startsWith(cur)) return part;
  return cur + part;
}

function validNonNegInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return null;
}

function isCompleteJsonObject(args: string): boolean {
  try {
    const v: unknown = JSON.parse(args || '{}');
    return typeof v === 'object' && v !== null && !Array.isArray(v);
  } catch {
    return false;
  }
}

function parseRecordJson(payload: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(payload);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function firstChoice(choices: unknown): Record<string, unknown> | null {
  if (!Array.isArray(choices) || !choices.length) return null;
  const first: unknown = choices[0];
  return first && typeof first === 'object' ? (first as Record<string, unknown>) : null;
}

/** 多行 data 暂存拼接：优先按 SSE 规范以 \n 连接；若切分点位于 JSON 字符串字面量中间导致换行非法，回退直接无分隔拼接。 */
function tryJoinPartialData(pending: string, nextPayload: string): string | null {
  for (const candidate of [`${pending}\n${nextPayload}`, `${pending}${nextPayload}`]) {
    try {
      JSON.parse(candidate);
      return candidate;
    } catch {
      /* 试下一种拼接方式 */
    }
  }
  return null;
}

export class OpenAiStreamParser {
  finished = false; // 收到 [DONE]
  usageSeen = false;
  outText = '';
  rawReason: string | undefined;
  /** 统计收到的非 JSON 数据行丢弃次数（诊断用，不抛错）。 */
  droppedNonJsonCount = 0;

  private readonly lines = new SseLineDecoder();
  private readonly reasonStripper = new ReasoningTagStripper();
  private readonly slots = new Map<number, ToolSlot>();
  private pendingPartial: string | null = null;
  private lastTouchedKey: number | null = null;
  private nextMapKey = 1;
  private seqCounter = 0;

  constructor(private readonly opts: OpenAiStreamParserOptions) {}

  push(chunk: Uint8Array): LLMChunk[] {
    const out: LLMChunk[] = [];
    for (const line of this.lines.push(chunk)) this.handleLine(line, out);
    return out;
  }

  finish(): LLMChunk[] {
    const out: LLMChunk[] = [];
    if (!this.finished) {
      for (const line of this.lines.finish()) this.handleLine(line, out);
    }
    const lastReasoning = this.reasonStripper.push('', true);
    if (lastReasoning) {
      this.outText += lastReasoning;
      out.push({ type: 'reasoning', text: lastReasoning });
    }
    if (this.pendingPartial !== null) {
      const tailPayload = this.pendingPartial;
      this.pendingPartial = null;
      this.consumeJsonPayload(tailPayload, out);
    }
    if (this.finished || this.rawReason !== undefined) {
      out.push(...this.emitToolCalls());
      this.pushUsageAndDone(out, this.rawReason === undefined && out.some((c) => c.type === 'tool_call') ? 'tool_calls' : this.rawReason);
      return out;
    }
    // 未收到 [DONE] 且无 finish_reason：仅当存在完整合法 JSON 参数的工具调用时允许合理收尾
    const active = [...this.slots.values()].filter((s) => s.name.trim());
    if (active.length > 0 && active.every((s) => isCompleteJsonObject(s.args))) {
      out.push(...this.emitToolCalls());
      this.pushUsageAndDone(out, 'tool_calls');
      return out;
    }
    throw new ModelResponseError(
      'STREAM_INTERRUPTED',
      `LLM 流异常中断 [${this.opts.providerId}]：连接已关闭但未收到 [DONE] 或完整工具调用结束标记`,
    );
  }

  private handleLine(line: string, out: LLMChunk[]): void {
    if (this.finished) return;
    const payload = extractSseDataPayload(line);
    if (payload === null || payload === '') return;
    if (this.pendingPartial !== null) {
      const joined = tryJoinPartialData(this.pendingPartial, payload);
      this.pendingPartial = null;
      if (joined !== null) {
        this.consumeJsonPayload(joined, out);
        return;
      }
    }
    if (payload === '[DONE]') {
      this.finished = true;
      return;
    }
    try {
      JSON.parse(payload);
      this.consumeJsonPayload(payload, out);
    } catch {
      this.pendingPartial = payload;
    }
  }

  private consumeJsonPayload(payload: string, out: LLMChunk[]): void {
    const json = parseRecordJson(payload);
    if (!json) return;
    if (typeof json.model === 'string') out.push({ type: 'model', model: json.model });
    this.emitUsageIfPresent(json.usage, out);
    const choice = firstChoice(json.choices);
    if (!choice) return;
    this.consumeChoice(choice, out);
  }

  private consumeChoice(choice: Record<string, unknown>, out: LLMChunk[]): void {
    if (typeof choice.finish_reason === 'string' && choice.finish_reason) this.rawReason = choice.finish_reason;
    const delta = (choice.delta ?? {}) as Record<string, unknown>;
    this.emitTextDelta(delta, out);
    this.emitReasoningDelta(delta, out);
    if (Array.isArray(delta.tool_calls)) {
      for (const item of delta.tool_calls) {
        if (item && typeof item === 'object') this.accumulateToolCall(item as Record<string, unknown>);
      }
    }
  }

  private emitTextDelta(delta: Record<string, unknown>, out: LLMChunk[]): void {
    if (typeof delta.content !== 'string' || !delta.content) return;
    this.outText += delta.content;
    out.push({ type: 'delta', text: delta.content });
  }

  private emitReasoningDelta(delta: Record<string, unknown>, out: LLMChunk[]): void {
    const raw = delta.reasoning_content ?? delta.reasoning;
    if (typeof raw !== 'string' || !raw) return;
    const cleaned = this.reasonStripper.push(raw);
    if (!cleaned) return;
    this.outText += cleaned;
    out.push({ type: 'reasoning', text: cleaned });
  }

  private emitUsageIfPresent(raw: unknown, out: LLMChunk[]): void {
    if (!raw || typeof raw !== 'object') return;
    this.usageSeen = true;
    const u = normalizeUsageDetailed(raw as Record<string, unknown>, {
      ...(this.opts.usageDialect ? { dialect: this.opts.usageDialect } : {}),
      ...(this.opts.usageCustomPaths?.length ? { customPaths: this.opts.usageCustomPaths } : {}),
    });
    out.push({ type: 'usage', ...usageChunkFields(u) });
  }

  private locateSlot(tc: Record<string, unknown>): ToolSlot {
    const explicitIdx = validNonNegInt(tc.index);
    const tcId = typeof tc.id === 'string' && tc.id ? tc.id : '';
    if (explicitIdx !== null) {
      const acc = this.slots.get(explicitIdx);
      if (acc && tcId && acc.id && acc.id !== tcId && acc.id !== tcId.slice(0, acc.id.length)) {
        // 不同完整 id 复用同一 index：另开槽位避免两个工具参数串接
        return this.createSlotAt(this.freshKey());
      }
      if (!acc) return this.createSlotAt(explicitIdx);
      this.lastTouchedKey = explicitIdx;
      return acc;
    }
    if (tcId) {
      for (const [k, s] of this.slots) {
        if (s.id === tcId) {
          this.lastTouchedKey = k;
          return s;
        }
      }
      return this.createSlotAt(this.freshKey());
    }
    if (this.lastTouchedKey !== null) {
      const last = this.slots.get(this.lastTouchedKey);
      if (last) return last;
    }
    return this.createSlotAt(this.freshKey());
  }

  private freshKey(): number {
    let k = this.nextMapKey++;
    while (this.slots.has(k)) k = this.nextMapKey++;
    return k;
  }

  private createSlotAt(key: number, seq?: number): ToolSlot {
    const acc: ToolSlot = { id: '', name: '', args: '', seq: seq ?? this.seqCounter++ };
    this.slots.set(key, acc);
    this.lastTouchedKey = key;
    return acc;
  }

  private accumulateToolCall(tc: Record<string, unknown>): void {
    const slot = this.locateSlot(tc);
    const fn = (tc.function ?? {}) as Record<string, unknown>;
    const idPart = typeof tc.id === 'string' ? tc.id : '';
    if (idPart && (!slot.id || idPart.startsWith(slot.id))) slot.id = idPart;
    const namePart = typeof fn.name === 'string' ? fn.name : '';
    if (namePart) slot.name = mergeToolName(slot.name, namePart);
    if (typeof fn.arguments === 'string') {
      slot.args += fn.arguments;
      this.outText += fn.arguments;
    }
  }

  private emitToolCalls(): LLMChunk[] {
    const list = [...this.slots.values()].filter((s) => s.name.trim()).sort((a, b) => a.seq - b.seq);
    this.slots.clear();
    return list.map((s) => ({
      type: 'tool_call' as const,
      toolCall: {
        id: s.id || `call_${Math.random().toString(36).slice(2, 10)}`,
        type: 'function' as const,
        function: { name: s.name, arguments: s.args },
      },
    }));
  }

  private pushUsageAndDone(out: LLMChunk[], rawReason: string | undefined): void {
    if (!this.usageSeen) {
      const estIn = this.opts.estimateInputTokens();
      const estOut = estimateTokens(this.outText);
      console.warn(`[provider:${this.opts.providerId}] 流结束但 usage 缺失，按估算计费（in≈${estIn}, out≈${estOut} tokens）`);
      out.push({ type: 'usage', input: estIn, output: estOut, estimated: true });
    }
    const reason = normalizeFinishReason(rawReason);
    out.push({ type: 'done', reason, rawReason });
  }
}
