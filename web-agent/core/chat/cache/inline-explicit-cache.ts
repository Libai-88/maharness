/**
 * core/chat/cache/inline-explicit-cache.ts —— Qwen/Kimi 请求内显式缓存适配。
 * Qwen：OpenAI 兼容请求体用 cache_control 断点 + prompt_cache_options.mode='explicit'；
 * Kimi：Chat Completions 用 prompt_cache_options.mode='implicit' 选 TTL，
 *       Anthropic 兼容端点用顶层 cache_control 选 TTL。
 * 两者都没有远程资源 CRUD/手动删除接口，生命周期表现为本地租约 + 供应商 TTL。
 */
import type {
  ExplicitCacheSpec,
  ExplicitCacheTransport,
  ExplicitCreateResult,
  ExplicitRenewResult,
  ExplicitResourceFamily,
} from './explicit-types';

export type InlineTtl = '5m' | '1h';

interface LooseBody {
  messages?: unknown;
  prompt_cache_options?: unknown;
  cache_control?: unknown;
  [key: string]: unknown;
}

function ttlSeconds(ttl: InlineTtl): number {
  return ttl === '1h' ? 3600 : 300;
}

function withCacheControl(content: unknown, ttl: InlineTtl): unknown {
  const marker = { type: 'ephemeral', ttl };
  if (typeof content === 'string' && content.length > 0) return [{ type: 'text', text: content, cache_control: marker }];
  if (!Array.isArray(content)) return content;
  let index = -1;
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i] as Record<string, unknown> | undefined;
    if (block && typeof block === 'object' && block.type === 'text') {
      index = i;
      break;
    }
  }
  if (index < 0) return content;
  return content.map((block, i) => (i === index ? { ...(block as object), cache_control: marker } : block));
}

/** Qwen 显式缓存：系统消息打 cache_control 断点，并声明显式模式 + TTL。 */
export function applyQwenExplicitCache(body: LooseBody, ttl: InlineTtl): LooseBody {
  const next: LooseBody = {
    ...body,
    prompt_cache_options: {
      ...(typeof body.prompt_cache_options === 'object' && body.prompt_cache_options ? body.prompt_cache_options : {}),
      mode: 'explicit',
      ttl,
    },
  };
  if (!Array.isArray(body.messages)) return next;
  let marked = false;
  next.messages = body.messages.map((raw) => {
    if (marked || !raw || typeof raw !== 'object') return raw;
    const message = { ...(raw as Record<string, unknown>) };
    if (message.role !== 'system') return raw;
    const content = withCacheControl(message.content, ttl);
    if (content === message.content) return raw;
    marked = true;
    return { ...message, content };
  });
  return next;
}

/** Kimi Chat Completions：TTL 选择（官方当前仅支持 implicit 模式 + 5m/1h TTL）。 */
export function applyKimiCacheTtl(body: LooseBody, ttl: InlineTtl): LooseBody {
  return {
    ...body,
    prompt_cache_options: {
      ...(typeof body.prompt_cache_options === 'object' && body.prompt_cache_options ? body.prompt_cache_options : {}),
      mode: 'implicit',
      ttl,
    },
  };
}

/** Kimi Anthropic 兼容端点：顶层 cache_control 指定写入 TTL（消息体内标记会被忽略）。 */
export function applyKimiAnthropicCacheTtl(body: LooseBody, ttl: InlineTtl): LooseBody {
  return { ...body, cache_control: { type: 'ephemeral', ttl } };
}

/** 请求内缓存的生命周期传输：创建/续期/清理都只维护本地租约，远程由供应商按 TTL 自动过期。 */
export class InlineCacheTransport implements ExplicitCacheTransport {
  readonly remote = false;

  constructor(
    readonly family: Extract<ExplicitResourceFamily, 'qwen' | 'kimi'>,
    private readonly now: () => number = Date.now,
  ) {}

  async create(spec: ExplicitCacheSpec): Promise<ExplicitCreateResult> {
    const ttl = Math.max(1, spec.ttlSeconds);
    return { id: `inline:${spec.family}:${spec.prefixHash}`, expiresAt: this.now() + ttl * 1000, inputTokens: spec.inputTokens };
  }

  async renew(_id: string, ttlSecondsValue: number): Promise<ExplicitRenewResult> {
    return { expiresAt: this.now() + Math.max(1, ttlSecondsValue) * 1000 };
  }

  async remove(): Promise<void> {
    /* 供应商不支持手动清除请求内缓存；本地租约由管理器释放，远程等 TTL 过期。 */
  }
}

export function inlineTtlSeconds(ttl: InlineTtl): number {
  return ttlSeconds(ttl);
}
