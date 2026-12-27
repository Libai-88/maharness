import { estimateTokens } from './sdk';
import { createEmbeddingClient } from './embedding-client';
import { currentPeriod, emptyUsage } from './embedding-config';
import type { EmbeddingService } from './embedding-service';
import type { MemoryEmbeddingConfig, MemoryEmbeddingUsage, MemoryEmbeddingView } from './embedding-types';

export interface EmbeddingRuntime {
  config: MemoryEmbeddingConfig;
  usage: Record<string, MemoryEmbeddingUsage>;
  active(): EmbeddingService | undefined;
  injected(): EmbeddingService | undefined;
  setInjected(service: EmbeddingService | undefined): void;
  setConfig(next: MemoryEmbeddingConfig): void;
  embedText(tenantId: string, text: string, persist: () => void): Promise<number[] | undefined>;
  view(tenantId: string, now: number): MemoryEmbeddingView;
}

function configuredClient(config: MemoryEmbeddingConfig): EmbeddingService | undefined {
  if (!config.enabled || !config.baseUrl || !config.model) return undefined;
  return createEmbeddingClient(config);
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
  if (configuredClient(config)) return 'settings';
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

function statusFor(source: MemoryEmbeddingView['source'], exceeded: boolean, usedPercent: number): MemoryEmbeddingView['status'] {
  if (source === 'none') return 'disabled';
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
): MemoryEmbeddingView {
  const source = sourceOf(config, injected);
  const period = currentPeriod(now);
  const stored = usage[tenantId];
  const used = stored && stored.period === period ? { ...stored } : emptyUsage(now);
  const tokenPercent = percentOf(used.tokens, config.maxTokensPerMonth);
  const costPercent = percentOf(used.estimatedCostUsd, config.maxCostPerMonthUsd);
  const usedPercent = Math.round(Math.max(tokenPercent, costPercent) * 10) / 10;
  const status = statusFor(source, isExceeded(config, used), usedPercent);
  return {
    ...config,
    source,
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

export function createEmbeddingRuntime(config: MemoryEmbeddingConfig, usage: Record<string, MemoryEmbeddingUsage>): EmbeddingRuntime {
  let injected: EmbeddingService | undefined;
  const active = (): EmbeddingService | undefined => configuredClient(config) ?? injected;
  return {
    config,
    usage,
    active,
    injected: () => injected,
    setInjected: (service) => {
      injected = service;
    },
    setConfig: (next) => {
      Object.assign(config, next);
    },
    view: (tenantId, now) => viewOf(config, usage, tenantId, now, injected),
    async embedText(tenantId, text, persistFn) {
      const service = active();
      if (!service) return undefined;
      const now = Date.now();
      const used = usageFor(usage, tenantId, now);
      const tokens = Math.max(1, estimateTokens(text.slice(0, 500)));
      if (budgetDenied(config, used, tokens)) {
        used.budgetDenied += 1;
        used.lastError = '月度 embedding 预算已用尽，已回退本地 bigram 检索';
        used.updatedAt = now;
        persistFn();
        return undefined;
      }
      try {
        const vector = await service.embed(text.slice(0, 500));
        if (!validVector(vector)) throw new Error('Embedding 服务返回了无效向量');
        used.tokens += tokens;
        used.calls += 1;
        used.estimatedCostUsd = Math.round((used.estimatedCostUsd + costOf(tokens, config) + Number.EPSILON) * 1e6) / 1e6;
        delete used.lastError;
        used.updatedAt = now;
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
): Promise<{ ok: boolean; latencyMs: number; dimensions?: number; model: string; error?: string }> {
  const started = Date.now();
  try {
    if (!draft.baseUrl || !draft.model) return { ok: false, latencyMs: 0, model: draft.model, error: '请先填写服务地址与模型名' };
    const client = createEmbeddingClient(draft);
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
