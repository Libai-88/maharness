/**
 * core/chat/cache/explicit-types.ts —— 显式缓存资源生命周期契约。
 * 不同供应商的显式缓存形态不同：Gemini 远程 cachedContents 资源、Qwen/Kimi 请求内断点/TTL。
 * 统一为可复用/续期/清理的资源租约，失败时返回 fallback 交给自动缓存。
 */
export type ExplicitResourceFamily = 'gemini' | 'qwen' | 'kimi' | 'mock';

export interface ExplicitCacheSpec {
  family: ExplicitResourceFamily;
  providerId: string;
  model: string;
  /** 会话/租户隔离键：同一前缀不同会话不共享资源 */
  sessionKey: string;
  /** 可缓存前缀的内容指纹 */
  prefixHash: string;
  ttlSeconds: number;
  inputTokens: number;
  /** USD / 百万 token / 小时；未提供则不计存储费 */
  storagePricePerMTokHour?: number;
  /** 供应商适配器创建资源所需的原始载荷（如 Gemini systemInstruction/contents） */
  payload?: Record<string, unknown>;
}

export interface ExplicitCreateResult {
  id: string;
  expiresAt?: number;
  inputTokens?: number;
}

export interface ExplicitRenewResult {
  expiresAt?: number;
}

export interface ExplicitCacheTransport {
  family: ExplicitResourceFamily;
  /** 是否存在供应商侧可删除的资源（Qwen/Kimi 请求内缓存无法手动清除，只能等 TTL） */
  remote: boolean;
  create(spec: ExplicitCacheSpec): Promise<ExplicitCreateResult>;
  renew(id: string, ttlSeconds: number): Promise<ExplicitRenewResult>;
  remove(id: string): Promise<void>;
}

export interface ExplicitCacheResource {
  id: string;
  key: string;
  family: ExplicitResourceFamily;
  providerId: string;
  model: string;
  sessionKey: string;
  prefixHash: string;
  ttlSeconds: number;
  inputTokens: number;
  createdAt: number;
  expiresAt: number;
  state: 'active' | 'expired' | 'deleted';
}

export type ExplicitAcquireResult =
  | { ok: true; resource: ExplicitCacheResource; reused: boolean; renewed: boolean }
  | { ok: false; fallback: 'automatic'; reason: string };

export interface ExplicitCacheStats {
  active: number;
  created: number;
  reused: number;
  renewed: number;
  deleted: number;
  expired: number;
  failed: number;
  storageTokenMs: number;
  storageCostUsd: number;
}
