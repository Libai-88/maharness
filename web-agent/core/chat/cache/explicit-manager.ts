/**
 * core/chat/cache/explicit-manager.ts —— 显式缓存资源租约管理。
 * 负责：按会话+前缀复用、临近过期续期、过期/手动清理、失败回落自动缓存、存储计费计量。
 */
import type {
  ExplicitAcquireResult,
  ExplicitCacheResource,
  ExplicitCacheSpec,
  ExplicitCacheStats,
  ExplicitCacheTransport,
} from './explicit-types';

interface Entry extends ExplicitCacheResource {
  storagePricePerMTokHour: number;
  meteredUntil: number;
  meteredTokenMs: number;
  meteredCostUsd: number;
}

export interface ExplicitCacheManagerOptions {
  transport: ExplicitCacheTransport;
  now?: () => number;
  /** 剩余寿命低于该比例时触发续期（有续期通道时） */
  renewThreshold?: number;
  maxResources?: number;
}

export function explicitResourceKey(
  spec: Pick<ExplicitCacheSpec, 'family' | 'providerId' | 'model' | 'sessionKey' | 'prefixHash'>,
): string {
  return [spec.family, spec.providerId, spec.model, spec.sessionKey, spec.prefixHash].join('\u0000');
}

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function segmentCost(tokens: number, ms: number, pricePerMTokHour: number): number {
  return (tokens * (ms / 3_600_000) * pricePerMTokHour) / 1_000_000;
}

export class ExplicitCacheManager {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly renewThreshold: number;
  private readonly maxResources: number;
  private counters = { created: 0, reused: 0, renewed: 0, deleted: 0, expired: 0, failed: 0 };
  private metered = { tokenMs: 0, costUsd: 0 };

  constructor(private readonly opts: ExplicitCacheManagerOptions) {
    this.now = opts.now ?? Date.now;
    this.renewThreshold = opts.renewThreshold ?? 0.2;
    this.maxResources = opts.maxResources ?? 128;
  }

  private accrue(entry: Entry, until: number): void {
    const elapsed = Math.max(0, Math.min(until, entry.expiresAt) - entry.meteredUntil);
    if (elapsed <= 0) return;
    entry.meteredTokenMs += entry.inputTokens * elapsed;
    entry.meteredCostUsd += segmentCost(entry.inputTokens, elapsed, entry.storagePricePerMTokHour);
    entry.meteredUntil = Math.min(until, entry.expiresAt);
  }

  private commitMeter(entry: Entry, active: boolean): void {
    if (active) return;
    this.metered.tokenMs += entry.meteredTokenMs;
    this.metered.costUsd += entry.meteredCostUsd;
    entry.meteredTokenMs = 0;
    entry.meteredCostUsd = 0;
  }

  private async bestEffortRemove(id: string): Promise<void> {
    try {
      await this.opts.transport.remove(id);
    } catch {
      this.counters.failed++;
    }
  }

  private async retire(entry: Entry, state: 'expired' | 'deleted'): Promise<void> {
    const now = this.now();
    this.accrue(entry, now);
    this.commitMeter(entry, false);
    entry.state = state;
    if (state === 'expired') this.counters.expired++;
    else this.counters.deleted++;
    if (this.opts.transport.remote) await this.bestEffortRemove(entry.id);
  }

  private async evictOldestIfNeeded(): Promise<void> {
    if (this.entries.size < this.maxResources) return;
    const oldest = [...this.entries.values()].sort((a, b) => a.expiresAt - b.expiresAt)[0];
    if (!oldest) return;
    await this.retire(oldest, 'expired');
    this.entries.delete(oldest.key);
  }

  private async renewEntry(entry: Entry, ttlSeconds: number): Promise<boolean> {
    const now = this.now();
    this.accrue(entry, now);
    try {
      const result = await this.opts.transport.renew(entry.id, ttlSeconds);
      this.metered.tokenMs += entry.meteredTokenMs;
      this.metered.costUsd += entry.meteredCostUsd;
      entry.meteredTokenMs = 0;
      entry.meteredCostUsd = 0;
      entry.meteredUntil = now;
      entry.ttlSeconds = ttlSeconds;
      entry.expiresAt = result.expiresAt ?? now + ttlSeconds * 1000;
      this.counters.renewed++;
      return true;
    } catch {
      return false;
    }
  }

  private async tryReuse(entry: Entry, spec: ExplicitCacheSpec): Promise<ExplicitAcquireResult | undefined> {
    const now = this.now();
    if (entry.state !== 'active' || entry.expiresAt <= now) return undefined;
    const remaining = entry.expiresAt - now;
    const ttlMs = positive(spec.ttlSeconds, entry.ttlSeconds) * 1000;
    let renewed = false;
    if (remaining <= ttlMs * this.renewThreshold) {
      renewed = await this.renewEntry(entry, Math.max(spec.ttlSeconds, entry.ttlSeconds));
    }
    if (!renewed) this.accrue(entry, now);
    this.counters.reused++;
    const resource: ExplicitCacheResource = { ...entry };
    return { ok: true, resource, reused: true, renewed };
  }

  private async expireIfNeeded(entry: Entry): Promise<void> {
    if (entry.state === 'active' && entry.expiresAt <= this.now()) {
      await this.retire(entry, 'expired');
      this.entries.delete(entry.key);
    }
  }

  private async createEntry(spec: ExplicitCacheSpec): Promise<ExplicitAcquireResult> {
    const now = this.now();
    try {
      const created = await this.opts.transport.create(spec);
      const ttlSeconds = positive(spec.ttlSeconds, 300);
      const inputTokens = created.inputTokens ?? Math.max(0, spec.inputTokens);
      const expiresAt = created.expiresAt ?? now + ttlSeconds * 1000;
      const entry: Entry = {
        id: created.id,
        key: explicitResourceKey(spec),
        family: spec.family,
        providerId: spec.providerId,
        model: spec.model,
        sessionKey: spec.sessionKey,
        prefixHash: spec.prefixHash,
        ttlSeconds,
        inputTokens,
        createdAt: now,
        expiresAt,
        state: 'active',
        storagePricePerMTokHour: Math.max(0, spec.storagePricePerMTokHour ?? 0),
        meteredUntil: now,
        meteredTokenMs: 0,
        meteredCostUsd: 0,
      };
      this.entries.set(entry.key, entry);
      this.counters.created++;
      return { ok: true, resource: { ...entry }, reused: false, renewed: false };
    } catch (error) {
      this.counters.failed++;
      return { ok: false, fallback: 'automatic', reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** 获取或创建会话级显式缓存资源；任何失败都不会抛出，而是回落到自动缓存。 */
  async acquire(spec: ExplicitCacheSpec): Promise<ExplicitAcquireResult> {
    if (spec.family !== this.opts.transport.family) {
      this.counters.failed++;
      return { ok: false, fallback: 'automatic', reason: `EXPLICIT_FAMILY_MISMATCH: ${spec.family}` };
    }
    const key = explicitResourceKey(spec);
    const existing = this.entries.get(key);
    if (existing) {
      await this.expireIfNeeded(existing);
      const current = this.entries.get(key);
      const reused = current ? await this.tryReuse(current, spec) : undefined;
      if (reused) return reused;
    }
    await this.evictOldestIfNeeded();
    return this.createEntry(spec);
  }

  /** 显式续期（update TTL）：按资源键定位，失败返回 false 由调用方决定是否重建。 */
  async renew(key: string, ttlSeconds: number): Promise<boolean> {
    const entry = this.entries.get(key);
    if (!entry) return false;
    await this.expireIfNeeded(entry);
    if (this.entries.get(key)?.state !== 'active') return false;
    return this.renewEntry(entry, positive(ttlSeconds, entry.ttlSeconds));
  }

  /** 手动释放单个资源（Qwen/Kimi 等无远程删除能力时仅本地结束租约）。 */
  async release(key: string): Promise<boolean> {
    const entry = this.entries.get(key);
    if (!entry || entry.state !== 'active') return false;
    await this.retire(entry, 'deleted');
    this.entries.delete(key);
    return true;
  }

  /** 清理某个会话的全部租约，不影响其他会话。 */
  async clearSession(sessionKey: string): Promise<number> {
    const targets = [...this.entries.values()].filter((entry) => entry.sessionKey === sessionKey && entry.state === 'active');
    for (const entry of targets) {
      await this.retire(entry, 'deleted');
      this.entries.delete(entry.key);
    }
    return targets.length;
  }

  /** 回收所有已过期资源，返回回收数量。 */
  async sweep(): Promise<number> {
    const now = this.now();
    const expired = [...this.entries.values()].filter((entry) => entry.state === 'active' && entry.expiresAt <= now);
    for (const entry of expired) {
      await this.retire(entry, 'expired');
      this.entries.delete(entry.key);
    }
    return expired.length;
  }

  /** 当前资源视图（不含内部计量字段）。 */
  resources(): ExplicitCacheResource[] {
    return [...this.entries.values()].map((entry) => ({ ...entry }));
  }

  /** 汇总统计：累计资源事件、活跃租约与存储计费（含当前活跃租约尚未结算的部分）。 */
  stats(): ExplicitCacheStats {
    const now = this.now();
    let storageTokenMs = this.metered.tokenMs;
    let storageCostUsd = this.metered.costUsd;
    for (const entry of this.entries.values()) {
      if (entry.state !== 'active') continue;
      const elapsed = Math.max(0, Math.min(now, entry.expiresAt) - entry.meteredUntil);
      storageTokenMs += entry.meteredTokenMs + entry.inputTokens * elapsed;
      storageCostUsd += entry.meteredCostUsd + segmentCost(entry.inputTokens, elapsed, entry.storagePricePerMTokHour);
    }
    return {
      active: [...this.entries.values()].filter((entry) => entry.state === 'active' && entry.expiresAt > now).length,
      ...this.counters,
      storageTokenMs,
      storageCostUsd,
    };
  }
}
