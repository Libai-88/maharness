/**
 * core/chat/cache/prefix.ts —— 请求前缀规范化、指纹与缓存代（epoch）追踪。
 * 缓存命中率的地基：tools/system 顺序稳定、动态内容只追加尾部、变更可解释。
 */
import { createHash } from 'node:crypto';
import { countMessageTokens, estimateTokens, type TokenizerAdapter } from '../../../kernel/core-sdk/model';
import type { LLMMessage, ToolDef } from '../../../kernel/plugin-api';

/** 稳定键排序的 JSON 序列化（对象键排序、数组保持顺序），用于指纹与请求体稳定。 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** 按名称排序的工具声明，供请求体与指纹共用（不改变工具语义，只固定顺序）。 */
export function sortedTools<T extends Pick<ToolDef, 'name'>>(tools: T[] | undefined): T[] {
  return [...(tools ?? [])].sort((a, b) => a.name.localeCompare(b.name));
}

export function canonicalTools(tools: Pick<ToolDef, 'name' | 'description' | 'parameters'>[] | undefined): string {
  return canonicalJson(
    sortedTools(tools).map((tool) => ({
      name: tool.name,
      description: tool.description ?? '',
      parameters: tool.parameters ?? {},
    })),
  );
}

export interface PrefixFingerprintInput {
  providerId: string;
  protocol?: string;
  model: string;
  system?: string;
  tools?: Pick<ToolDef, 'name' | 'description' | 'parameters'>[];
  /** 压缩锚点/首条消息摘要等稳定前缀；用于在压缩替换历史时改变指纹。 */
  anchor?: string;
}

export function computePrefixFingerprint(input: PrefixFingerprintInput): string {
  const payload = canonicalJson({
    providerId: input.providerId,
    protocol: input.protocol ?? 'openai',
    model: input.model,
    system: input.system ?? '',
    tools: canonicalTools(input.tools),
    anchor: input.anchor ?? '',
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 32);
}

export function estimatePrefixTokens(messages: LLMMessage[], tools?: Pick<ToolDef, 'name' | 'description' | 'parameters'>[]): number {
  const systemMessages = messages.filter((m) => m.role === 'system');
  const toolsTokens = tools?.length ? estimateTokens(canonicalTools(tools)) : 0;
  return countMessageTokens(systemMessages) + toolsTokens;
}

export function estimateRequestTokens(
  messages: LLMMessage[],
  tools?: Pick<ToolDef, 'name' | 'description' | 'parameters'>[],
  tokenizer?: TokenizerAdapter,
): number {
  return countMessageTokens(messages, tokenizer) + (tools?.length ? estimateTokens(canonicalTools(tools)) : 0);
}

export function historicalAnchor(messages: LLMMessage[], systemPrompt?: string): string {
  const firstNonSystem = messages.find((m) => m.role !== 'system');
  if (!firstNonSystem) return systemPrompt ?? '';
  return `${firstNonSystem.role}:${firstNonSystem.content ?? ''}`;
}

export interface CacheEpochObservation {
  epoch: string;
  fingerprint: string;
  changed: boolean;
  changeReason: string;
}

interface LastObservation {
  fingerprint: string;
  route: string;
  epoch: string;
  lastSeen: number;
}

/**
 * 会话级前缀代追踪：仅用于解释本会话为何 miss 与生成稳定 routing key；
 * 不缓存任何模型输出，条目按容量淘汰。
 */
export class CacheEpochTracker {
  private readonly states = new Map<string, LastObservation>();
  constructor(private readonly maxEntries = 500) {}

  observe(input: { sessionKey: string; routeKey: string; fingerprint: string; hintReason?: string }): CacheEpochObservation {
    const now = Date.now();
    const prev = this.states.get(input.sessionKey);
    let changed = true;
    let changeReason = input.hintReason ?? 'initial';
    if (prev) {
      if (prev.fingerprint === input.fingerprint && prev.route === input.routeKey) {
        changed = false;
        changeReason = '';
      } else if (prev.route !== input.routeKey) {
        changeReason = input.hintReason ?? (prev.route.startsWith('model') ? 'model-switch' : 'provider-switch');
      } else {
        changeReason = input.hintReason ?? 'prefix-change';
      }
    }
    const epoch = createHash('sha256').update(`${input.routeKey}|${input.fingerprint}`).digest('hex').slice(0, 12);
    this.states.set(input.sessionKey, { fingerprint: input.fingerprint, route: input.routeKey, epoch, lastSeen: now });
    if (this.states.size > this.maxEntries) {
      const oldest = [...this.states.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
      if (oldest) this.states.delete(oldest[0]);
    }
    return { epoch, fingerprint: input.fingerprint, changed, changeReason };
  }

  clear(): void {
    this.states.clear();
  }
}
