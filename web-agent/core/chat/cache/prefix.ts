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
  // 码点比较，不依赖运行环境 locale，保证跨机器前缀稳定。
  return [...(tools ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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

export interface PrefixComponents {
  systemHash: string;
  toolsHash: string;
  contextHash: string;
  anchorHash: string;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** 前缀分组哈希：用于把指纹变化归因到 system / tools / 稳定上下文 / 历史锚点。 */
export function computePrefixComponents(input: {
  system?: string;
  tools?: Pick<ToolDef, 'name' | 'description' | 'parameters'>[];
  messages: LLMMessage[];
  anchor?: string;
}): PrefixComponents {
  const stableContext: string[] = [];
  for (const message of input.messages) {
    if (message.role === 'system') continue;
    const isUser = message.context ? message.context.source === 'user' : message.role === 'user';
    if (isUser) break;
    stableContext.push(`${message.role}:${message.context?.id ?? message.context?.source ?? ''}:${message.content ?? ''}`);
  }
  return {
    systemHash: shortHash(input.system ?? ''),
    toolsHash: shortHash(canonicalTools(input.tools)),
    contextHash: shortHash(stableContext.join('\n')),
    anchorHash: shortHash(input.anchor ?? ''),
  };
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
  // 压缩锚点需覆盖“首个真实用户消息之前”的上下文消息（persona/rules/记忆注入等），
  // 否则这类上下文更新不会改变指纹，旧缓存前缀被误判复用。最多取前 8 条，避免长历史抖动。
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    parts.push(`${message.role}:${message.content ?? ''}`);
    const isUser = message.context ? message.context.source === 'user' : message.role === 'user';
    if (isUser || parts.length >= 8) break;
  }
  return parts.length ? parts.join('\n') : (systemPrompt ?? '');
}

function routeSwitchReason(prevRoute: string, nextRoute: string): string {
  if (prevRoute.includes('|') && nextRoute.includes('|')) {
    const [prevProvider, prevModel] = prevRoute.split('|');
    const [nextProvider, nextModel] = nextRoute.split('|');
    return prevProvider === nextProvider && prevModel !== nextModel ? 'model-switch' : 'provider-switch';
  }
  return prevRoute.startsWith('model') ? 'model-switch' : 'provider-switch';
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
  components?: PrefixComponents;
}

function attributePrefixChange(previous: PrefixComponents | undefined, next: PrefixComponents | undefined): string {
  if (!previous || !next) return 'prefix-change';
  if (previous.systemHash !== next.systemHash) return 'system-changed';
  if (previous.toolsHash !== next.toolsHash) return 'tools-changed';
  if (previous.contextHash !== next.contextHash) return 'context-changed';
  return 'prefix-change';
}

/**
 * 会话级前缀代追踪：仅用于解释本会话为何 miss 与生成稳定 routing key；
 * 不缓存任何模型输出，条目按容量淘汰。
 */
export class CacheEpochTracker {
  private readonly states = new Map<string, LastObservation>();
  constructor(private readonly maxEntries = 500) {}

  observe(input: {
    lineage?: string;
    sessionKey: string;
    routeKey: string;
    fingerprint: string;
    hintReason?: string;
    components?: PrefixComponents;
  }): CacheEpochObservation {
    const now = Date.now();
    // 按谱系（lineage）而非会话别名归并，避免同名会话/子运行互相覆盖观测。
    const key = input.lineage ?? input.sessionKey;
    const prev = this.states.get(key);
    let changed = true;
    let changeReason = input.hintReason ?? 'initial';
    if (prev) {
      if (prev.fingerprint === input.fingerprint && prev.route === input.routeKey) {
        changed = false;
        changeReason = '';
      } else if (prev.route !== input.routeKey) {
        changeReason = input.hintReason ?? routeSwitchReason(prev.route, input.routeKey);
      } else {
        changeReason = input.hintReason ?? attributePrefixChange(prev.components, input.components);
      }
    }
    const epoch = createHash('sha256').update(`${input.routeKey}|${input.fingerprint}`).digest('hex').slice(0, 12);
    // Map 插入顺序即 LRU 顺序：命中/更新先删后插，超限时直接淘汰队首。
    this.states.delete(key);
    this.states.set(key, {
      fingerprint: input.fingerprint,
      route: input.routeKey,
      epoch,
      lastSeen: now,
      ...(input.components ? { components: input.components } : {}),
    });
    while (this.states.size > this.maxEntries) {
      const oldest = this.states.keys().next().value;
      if (oldest === undefined) break;
      this.states.delete(oldest);
    }
    return { epoch, fingerprint: input.fingerprint, changed, changeReason };
  }

  clear(): void {
    this.states.clear();
  }
}
