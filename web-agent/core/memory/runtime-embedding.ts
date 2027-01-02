import { estimateTokens } from './sdk';
import { createEmbeddingClient } from './embedding-client';
import { currentPeriod, emptyUsage } from './embedding-config';
import type { EmbeddingService } from './embedding-service';
import type { EmbeddingVaultAccess, MemoryEmbeddingConfig, MemoryEmbeddingUsage, MemoryEmbeddingView } from './embedding-types';

export interface EmbeddingRuntime {
  config: MemoryEmbeddingConfig;
  usage: Record<string, MemoryEmbeddingUsage>;
  active(tenantId?: string): EmbeddingService | undefined;
  injected(): EmbeddingService | undefined;
  setInjected(service: EmbeddingService | undefined): void;
  setVault(vault: EmbeddingVaultAccess | undefined): void;
  setConfig(next: MemoryEmbeddingConfig): void;
  embedText(tenantId: string, text: string, persist: () => void): Promise<number[] | undefined>;
  view(tenantId: string, now: number): MemoryEmbeddingView;
}

export interface EmbeddingTestOptions {
  apiKeyOverride?: string;
  vault?: EmbeddingVaultAccess;
  tenantId?: string;
  env?: NodeJS.ProcessEnv;
}

function isConfigured(config: MemoryEmbeddingConfig): boolean {
  return !!(config.enabled && config.baseUrl && config.model);
}

function resolveVaultKey(ref: string, tenantId: string, vault: EmbeddingVaultAccess | undefined): { key?: string; error?: string } {
  if (!vault) return { error: `未连接本机加密保管库，无法读取密钥引用 ${ref}` };
  try {
    const value = vault.get(tenantId, ref);
    if (!value) return { error: `保管库中未找到密钥引用 ${ref}，请先在本页保存 API Key` };
    return { key: value };
  } catch (error) {
    return { error: `读取保管库密钥失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

function hasVaultKey(ref: string, tenantId: string, vault: EmbeddingVaultAccess | undefined): boolean {
  if (!vault) return false;
  try {
    if (vault.has) return vault.has(tenantId, ref);
    return !!vault.get(tenantId, ref);
  } catch {
    return false;
  }
}

function apiKeySourceOf(
  config: MemoryEmbeddingConfig,
  tenantId: string,
  vault: EmbeddingVaultAccess | undefined,
): MemoryEmbeddingView['apiKeySource'] {
  if (config.apiKeyRef) return hasVaultKey(config.apiKeyRef, tenantId, vault) ? 'vault' : 'none';
  return config.apiKeyEnv && process.env[config.apiKeyEnv] ? 'env' : 'none';
}

function failingClient(model: string, message: string): EmbeddingService {
  return {
    model,
    embed: async () => {
      throw new Error(message);
    },
  };
}

function configuredClient(
  config: MemoryEmbeddingConfig,
  tenantId: string,
  vault: EmbeddingVaultAccess | undefined,
): EmbeddingService | undefined {
  if (!isConfigured(config)) return undefined;
  if (!config.apiKeyRef) return createEmbeddingClient(config);
  const resolved = resolveVaultKey(config.apiKeyRef, tenantId, vault);
  if (resolved.error) return failingClient(config.model, resolved.error);
  return createEmbeddingClient(config, process.env, fetch, resolved.key);
}

function usageFor(usage: Record<string, MemoryEmbeddingUsage>, tenantId: string, now: number): MemoryEmbeddingUsage {
  const period = currentPeriod(now);
  const existing = usage[tenantId];
  if (!existing || existing.period !== period) {
    const next = emptyUsage(now);
    usage[tenantId] = next;
    return next;
  }
  return existing;
}

function costOf(tokens: number, config: MemoryEmbeddingConfig): number {
  return Math.round(((tokens / 1_000_000) * config.pricePerMillionTokens + Number.EPSILON) * 1e6) / 1e6;
}

function budgetDenied(config: MemoryEmbeddingConfig, used: MemoryEmbeddingUsage, tokens: number): boolean {
  if (config.maxTokensPerMonth > 0 && used.tokens + tokens > config.maxTokensPerMonth) return true;
  const cost = costOf(tokens, config);
  return config.maxCostPerMonthUsd > 0 && used.estimatedCostUsd + cost > config.maxCostPerMonthUsd + 1e-9;
}

function recordFailure(used: MemoryEmbeddingUsage, now: number, message: string): void {
  used.failures += 1;
  used.lastError = message.replace(/\s+/g, ' ').slice(0, 160);
  used.updatedAt = now;
}

function sourceOf(config: MemoryEmbeddingConfig, injected: EmbeddingService | undefined): MemoryEmbeddingView['source'] {
  if (isConfigured(config)) return 'settings';
  return injected ? 'service' : 'none';
}

function percentOf(used: number, limit: number): number {
  return limit > 0 ? (used / limit) * 100 : 0;
}

function remainingOf(limit: number, used: number): number {
  return limit > 0 ? Math.max(0, limit - used) : 0;
}

function isExceeded(config: MemoryEmbeddingConfig, used: MemoryEmbeddingUsage): boolean {
  if (config.maxTokensPerMonth > 0 && used.tokens >= config.maxTokensPerMonth) return true;
  return config.maxCostPerMonthUsd > 0 && used.estimatedCostUsd >= config.maxCostPerMonthUsd - 1e-9;
}

function statusFor(
  source: MemoryEmbeddingView['source'],
  exceeded: boolean,
  usedPercent: number,
  missingVaultKey: boolean,
): MemoryEmbeddingView['status'] {
  if (source === 'none') return 'disabled';
  if (missingVaultKey) return 'unconfigured';
  if (exceeded) return 'exceeded';
  if (usedPercent >= 80) return 'near_limit';
  return 'ok';
}

function validVector(vector: unknown): vector is number[] {
  if (!Array.isArray(vector) || !vector.length) return false;
  return vector.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function viewOf(
  config: MemoryEmbeddingConfig,
  usage: Record<string, MemoryEmbeddingUsage>,
  tenantId: string,
  now: number,
  injected: EmbeddingService | undefined,
  vault: EmbeddingVaultAccess | undefined,
): MemoryEmbeddingView {
  const source = sourceOf(config, injected);
  const apiKeySource = apiKeySourceOf(config, tenantId, vault);
  const period = currentPeriod(now);
  const stored = usage[tenantId];
  const used = stored && stored.period === period ? { ...stored } : emptyUsage(now);
  const tokenPercent = percentOf(used.tokens, config.maxTokensPerMonth);
  const costPercent = percentOf(used.estimatedCostUsd, config.maxCostPerMonthUsd);
  const usedPercent = Math.round(Math.max(tokenPercent, costPercent) * 10) / 10;
  const missingVaultKey = !!config.apiKeyRef && apiKeySource === 'none';
  const status = statusFor(source, isExceeded(config, used), usedPercent, missingVaultKey);
  return {
    ...config,
    source,
    apiKeySource,
    ...(injected ? { serviceModel: injected.model } : {}),
    status,
    usage: used,
    budget: {
      tokensUsed: used.tokens,
      tokensLimit: config.maxTokensPerMonth,
      tokensRemaining: remainingOf(config.maxTokensPerMonth, used.tokens),
      costUsed: used.estimatedCostUsd,
      costLimit: config.maxCostPerMonthUsd,
      costRemaining: remainingOf(config.maxCostPerMonthUsd, used.estimatedCostUsd),
      usedPercent,
    },
  };
}

function createVectorCache(limit = 128) {
  const entries = new Map<string, number[]>();
  return {
    get(key: string): number[] | undefined {
      const hit = entries.get(key);
      if (!hit) return undefined;
      entries.delete(key);
      entries.set(key, hit);
      return [...hit];
    },
    set(key: string, vector: number[]) {
      entries.delete(key);
      entries.set(key, [...vector]);
      while (entries.size > limit) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    clear: () => entries.clear(),
  };
}

export function createEmbeddingRuntime(config: MemoryEmbeddingConfig, usage: Record<string, MemoryEmbeddingUsage>): EmbeddingRuntime {
  let injected: EmbeddingService | undefined;
  let vault: EmbeddingVaultAccess | undefined;
  const cache = createVectorCache();
  const active = (tenantId = 'default'): EmbeddingService | undefined => configuredClient(config, tenantId, vault) ?? injected;
  return {
    config,
    usage,
    active,
    injected: () => injected,
    setInjected: (service) => {
      injected = service;
      cache.clear();
    },
    setVault: (next) => {
      vault = next;
      cache.clear();
    },
    setConfig: (next) => {
      Object.assign(config, next);
      cache.clear();
    },
    view: (tenantId, now) => viewOf(config, usage, tenantId, now, injected, vault),
    async embedText(tenantId, text, persistFn) {
      const service = active(tenantId);
      if (!service) return undefined;
      const input = text.slice(0, 500);
      const key = `${service.model}\u0000${input}`;
      const cached = cache.get(key);
      if (cached) return cached;
      const now = Date.now();
      const used = usageFor(usage, tenantId, now);
      const tokens = Math.max(1, estimateTokens(input));
      if (budgetDenied(config, used, tokens)) {
        used.budgetDenied += 1;
        used.lastError = '月度 embedding 预算已用尽，已回退本地 bigram 检索';
        used.updatedAt = now;
        persistFn();
        return undefined;
      }
      try {
        const vector = await service.embed(input);
        if (!validVector(vector)) throw new Error('Embedding 服务返回了无效向量');
        used.tokens += tokens;
        used.calls += 1;
        used.estimatedCostUsd = Math.round((used.estimatedCostUsd + costOf(tokens, config) + Number.EPSILON) * 1e6) / 1e6;
        delete used.lastError;
        used.updatedAt = now;
        cache.set(key, vector);
        persistFn();
        return vector;
      } catch (error) {
        recordFailure(used, now, error instanceof Error ? error.message : String(error));
        persistFn();
        return undefined;
      }
    },
  };
}

export async function testEmbeddingConnection(
  draft: MemoryEmbeddingConfig,
  sample = 'maharness embedding connectivity check',
  options: EmbeddingTestOptions = {},
): Promise<{ ok: boolean; latencyMs: number; dimensions?: number; model: string; error?: string }> {
  const started = Date.now();
  try {
    if (!draft.baseUrl || !draft.model) return { ok: false, latencyMs: 0, model: draft.model, error: '请先填写服务地址与模型名' };
    let keyOverride = options.apiKeyOverride;
    if (keyOverride === undefined && draft.apiKeyRef) {
      const resolved = resolveVaultKey(draft.apiKeyRef, options.tenantId ?? 'default', options.vault);
      if (resolved.error) return { ok: false, latencyMs: 0, model: draft.model, error: resolved.error };
      keyOverride = resolved.key;
    }
    const client = createEmbeddingClient(draft, options.env ?? process.env, fetch, keyOverride);
    const vector = await client.embed(sample);
    return { ok: true, latencyMs: Date.now() - started, dimensions: vector.length, model: draft.model };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      model: draft.model,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
