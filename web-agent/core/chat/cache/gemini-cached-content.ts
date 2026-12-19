/**
 * core/chat/cache/gemini-cached-content.ts —— Gemini cachedContents 资源协议适配。
 * 依据 Google AI v1beta：POST /cachedContents、PATCH /{name}?updateMask=ttl、DELETE /{name}。
 */
import type {
  ExplicitCacheSpec,
  ExplicitCacheTransport,
  ExplicitCreateResult,
  ExplicitRenewResult,
  ExplicitResourceFamily,
} from './explicit-types';
import { geminiApiRoot } from '../gemini';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface GeminiCachedContentOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

interface GeminiCachedContentResponse {
  name?: string;
  expireTime?: string;
  usageMetadata?: { totalTokenCount?: number };
  error?: { message?: string };
}

const GEMINI_DEFAULT_BASE = 'https://generativelanguage.googleapis.com';

/** 拼接 cachedContents 路径：保留 cachedContents/xxx 斜杠，逐段编码。 */
export function geminiResourcePath(id: string): string {
  return id
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** 构造创建 cachedContents 的请求体；payload 需包含 contents / 可选 systemInstruction。 */
export function geminiCachedContentBody(spec: ExplicitCacheSpec): Record<string, unknown> {
  if (!spec.payload || typeof spec.payload !== 'object') {
    throw new Error('GEMINI_CACHE_PAYLOAD_REQUIRED');
  }
  return {
    model: spec.model.startsWith('models/') ? spec.model : `models/${spec.model}`,
    ...spec.payload,
    ttl: `${Math.max(1, Math.floor(spec.ttlSeconds))}s`,
  };
}

function parseExpireTime(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

async function readGeminiJson(res: Response): Promise<GeminiCachedContentResponse> {
  let data: GeminiCachedContentResponse = {};
  try {
    data = (await res.json()) as GeminiCachedContentResponse;
  } catch {
    /* 非 JSON 错误体 */
  }
  if (!res.ok) {
    const detail = data.error?.message ?? res.statusText ?? 'unknown';
    throw new Error(`GEMINI_CACHE_HTTP_${res.status}: ${detail}`);
  }
  return data;
}

export class GeminiCachedContentTransport implements ExplicitCacheTransport {
  readonly family: ExplicitResourceFamily = 'gemini';
  readonly remote = true;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly opts: GeminiCachedContentOptions) {
    this.baseUrl = geminiApiRoot(opts.baseUrl ?? GEMINI_DEFAULT_BASE);
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  }

  private headers(): Record<string, string> {
    return { 'Content-Type': 'application/json', 'x-goog-api-key': this.opts.apiKey };
  }

  async create(spec: ExplicitCacheSpec): Promise<ExplicitCreateResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1beta/cachedContents`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(geminiCachedContentBody(spec)),
    });
    const data = await readGeminiJson(res);
    if (!data.name) throw new Error('GEMINI_CACHE_MISSING_NAME');
    return {
      id: data.name,
      expiresAt: parseExpireTime(data.expireTime) ?? Date.now() + spec.ttlSeconds * 1000,
      inputTokens: data.usageMetadata?.totalTokenCount ?? spec.inputTokens,
    };
  }

  async renew(id: string, ttlSeconds: number): Promise<ExplicitRenewResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1beta/${geminiResourcePath(id)}?updateMask=ttl`, {
      method: 'PATCH',
      headers: this.headers(),
      body: JSON.stringify({ ttl: `${Math.max(1, Math.floor(ttlSeconds))}s` }),
    });
    const data = await readGeminiJson(res);
    return { expiresAt: parseExpireTime(data.expireTime) ?? Date.now() + ttlSeconds * 1000 };
  }

  async remove(id: string): Promise<void> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1beta/${geminiResourcePath(id)}`, {
      method: 'DELETE',
      headers: this.headers(),
    });
    if (!res.ok) {
      const data = await readGeminiJson(res);
      void data;
    }
  }
}
