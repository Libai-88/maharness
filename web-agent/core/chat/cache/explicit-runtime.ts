/**
 * core/chat/cache/explicit-runtime.ts —— 显式缓存资源接入 provider 请求主链。
 * 每个 provider 实例持有自己的 ExplicitCacheManager：
 *  - Gemini 原生协议：先 acquire 远程 cachedContents 资源，再在请求体引用 cachedContent；
 *  - Qwen / Kimi：维护请求内缓存租约，向 OpenAI/Anthropic 请求体注入显式断点/TTL；
 *  - 失败一律回落 automatic，不抛异常；400 降级时释放租约并关闭显式提示。
 */
import type { ChatCachePlan, LLMMessage, ToolDef } from '../../../kernel/plugin-api';
import { ExplicitCacheManager } from './explicit-manager';
import type { ExplicitResourceFamily } from './explicit-types';
import { GeminiCachedContentTransport } from './gemini-cached-content';
import { InlineCacheTransport, applyKimiAnthropicCacheTtl, applyKimiCacheTtl, applyQwenExplicitCache } from './inline-explicit-cache';
import { buildGeminiCachePayload, geminiApiRoot } from '../gemini';

const TTL_SECONDS: Record<string, number> = { '5m': 300, '30m': 1800, '1h': 3600, '12h': 43200 };

export function explicitTtlSeconds(ttl: ChatCachePlan['ttl']): number {
  return ttl ? (TTL_SECONDS[ttl] ?? 300) : 300;
}

function inlineTtl(plan: ChatCachePlan): '5m' | '1h' {
  return plan.ttl === '1h' ? '1h' : '5m';
}

export interface ExplicitCacheRuntimeOptions {
  providerId: string;
  protocol: string;
  apiKey: string;
  baseUrl: string;
  now?: () => number;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface ExplicitPrepareInput {
  model: string;
  messages: LLMMessage[];
  tools?: ToolDef[];
  plan?: ChatCachePlan;
  storagePricePerMTokHour?: number;
}

export class ExplicitCacheRuntime {
  private readonly managers = new Map<ExplicitResourceFamily, ExplicitCacheManager>();

  constructor(private readonly opts: ExplicitCacheRuntimeOptions) {}

  private managerFor(family: ExplicitResourceFamily): ExplicitCacheManager | undefined {
    const existing = this.managers.get(family);
    if (existing) return existing;
    let manager: ExplicitCacheManager | undefined;
    if (family === 'gemini') {
      if (this.opts.protocol !== 'gemini') return undefined;
      manager = new ExplicitCacheManager({
        transport: new GeminiCachedContentTransport({
          apiKey: this.opts.apiKey,
          baseUrl: geminiApiRoot(this.opts.baseUrl),
          ...(this.opts.fetchImpl ? { fetchImpl: this.opts.fetchImpl } : {}),
        }),
        ...(this.opts.now ? { now: this.opts.now } : {}),
      });
    } else if (family === 'qwen' || family === 'kimi') {
      manager = new ExplicitCacheManager({
        transport: new InlineCacheTransport(family, this.opts.now),
        ...(this.opts.now ? { now: this.opts.now } : {}),
      });
    }
    if (manager) this.managers.set(family, manager);
    return manager;
  }

  private compatible(family: ChatCachePlan['explicitFamily']): boolean {
    const protocol = (this.opts.protocol || 'openai').toLowerCase();
    if (family === 'gemini') return protocol === 'gemini';
    if (family === 'qwen') return protocol === 'openai';
    if (family === 'kimi') return protocol === 'openai' || protocol === 'anthropic';
    return false;
  }

  private payloadFor(input: ExplicitPrepareInput, family: ChatCachePlan['explicitFamily']): Record<string, unknown> | null {
    if (family === 'gemini') return buildGeminiCachePayload(input.messages, input.tools);
    if (family === 'qwen') {
      const hasSystem = input.messages.some((m) => m.role === 'system' && String(m.content ?? '').trim().length > 0);
      return hasSystem ? {} : null;
    }
    return {};
  }

  /** 为单次请求准备显式缓存计划；成功时补上资源 id，失败/不满足条件回落到自动缓存计划。 */
  async prepare(input: ExplicitPrepareInput): Promise<ChatCachePlan | undefined> {
    const plan = input.plan;
    if (!plan?.explicitResource || !plan.explicitFamily) return plan;
    const family = plan.explicitFamily;
    if (!this.compatible(family)) return { ...plan, explicitResource: false, explicitResourceId: undefined };
    const manager = this.managerFor(family);
    if (!manager) return { ...plan, explicitResource: false, explicitResourceId: undefined };
    const payload = this.payloadFor(input, family);
    if (!payload) return { ...plan, explicitResource: false, explicitResourceId: undefined };
    await manager.sweep();
    const acquired = await manager.acquire({
      family,
      providerId: this.opts.providerId,
      model: input.model,
      sessionKey: plan.explicitScopeKey ?? plan.prefixFingerprint ?? 'default',
      prefixHash: plan.prefixFingerprint ?? 'prefix',
      ttlSeconds: explicitTtlSeconds(plan.ttl),
      inputTokens: plan.estimatedPrefixTokens ?? 0,
      ...(input.storagePricePerMTokHour !== undefined ? { storagePricePerMTokHour: input.storagePricePerMTokHour } : {}),
      ...(family === 'gemini' ? { payload } : {}),
    });
    if (!acquired.ok) {
      return { ...plan, explicitResource: false, explicitResourceId: undefined };
    }
    return { ...plan, explicitResource: true, explicitResourceId: acquired.resource.id };
  }

  /** 400 降级或取消显式提示时释放该会话租约（Gemini 会 DELETE 远程资源，内联仅结束本地租约）。 */
  async releasePlan(plan: ChatCachePlan | undefined): Promise<void> {
    if (!plan?.explicitFamily || !plan.explicitScopeKey) return;
    const manager = this.managers.get(plan.explicitFamily);
    if (!manager) return;
    await manager.clearSession(plan.explicitScopeKey);
  }

  /** 诊断视图：当前各 family 显式资源管理器统计。 */
  stats(): Record<string, ReturnType<ExplicitCacheManager['stats']>> {
    const out: Record<string, ReturnType<ExplicitCacheManager['stats']>> = {};
    for (const [family, manager] of this.managers) out[family] = manager.stats();
    return out;
  }
}

/** OpenAI 兼容请求体注入 Qwen/Kimi 显式缓存字段（不需要时原样返回）。 */
export function applyExplicitOpenAIBody(body: Record<string, unknown>, plan: ChatCachePlan | undefined): Record<string, unknown> {
  if (!plan?.explicitResource || plan.disabledHints?.includes('all')) return body;
  const ttl = inlineTtl(plan);
  if (plan.explicitFamily === 'qwen') return applyQwenExplicitCache(body, ttl);
  if (plan.explicitFamily === 'kimi') return applyKimiCacheTtl(body, ttl);
  return body;
}

/** Anthropic 兼容请求体注入 Kimi 顶层 cache_control（不需要时原样返回）。 */
export function applyExplicitAnthropicBody(body: Record<string, unknown>, plan: ChatCachePlan | undefined): Record<string, unknown> {
  if (!plan?.explicitResource || plan.disabledHints?.includes('all') || plan.explicitFamily !== 'kimi') return body;
  return applyKimiAnthropicCacheTtl(body, inlineTtl(plan));
}
