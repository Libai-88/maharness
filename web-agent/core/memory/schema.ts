export type MemorySource = 'user' | 'agent' | 'tool' | 'import' | 'system';

export interface MemoryFact {
  id: string;
  text: string;
  ts: number;
  source: MemorySource;
  confidence: number;
  expiresAt?: number;
  revokedAt?: number;
  conflictsWith: string[];
  /** 置顶事实在召回评分中始终优先，且不会在容量淘汰时先被清掉。 */
  pinned: boolean;
  /** 候选晋升命中已有记忆时的证据强化计数与最近确认时间。 */
  reinforceCount?: number;
  lastConfirmedAt?: number;
  /** 记忆所属租户；旧数据缺省为 default。 */
  tenantId: string;
}

export interface MemoryFactInput {
  source?: MemorySource;
  confidence?: number;
  expiresAt?: number;
  conflictsWith?: string[];
  pinned?: boolean;
  tenantId?: string;
}

export function normalizeFact(raw: Partial<MemoryFact> & { id: string; text: string; ts: number }): MemoryFact {
  const confidence = Number(raw.confidence);
  return {
    id: raw.id,
    text: raw.text,
    ts: raw.ts,
    source: raw.source ?? 'agent',
    confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.8,
    ...(Number.isFinite(raw.expiresAt) ? { expiresAt: raw.expiresAt } : {}),
    ...(Number.isFinite(raw.revokedAt) ? { revokedAt: raw.revokedAt } : {}),
    conflictsWith: Array.isArray(raw.conflictsWith) ? raw.conflictsWith.filter((id): id is string => typeof id === 'string') : [],
    pinned: raw.pinned === true,
    ...(Number.isFinite(raw.reinforceCount) && Number(raw.reinforceCount) > 0
      ? { reinforceCount: Math.trunc(Number(raw.reinforceCount)) }
      : {}),
    ...(Number.isFinite(raw.lastConfirmedAt) ? { lastConfirmedAt: raw.lastConfirmedAt } : {}),
    tenantId: typeof raw.tenantId === 'string' && raw.tenantId.trim() ? raw.tenantId.trim() : 'default',
  };
}

export function isFactActive(fact: MemoryFact, now = Date.now()): boolean {
  return fact.revokedAt === undefined && (fact.expiresAt === undefined || fact.expiresAt > now);
}

export function buildFact(id: string, text: string, now: number, input: MemoryFactInput = {}): MemoryFact {
  return normalizeFact({
    id,
    text,
    ts: now,
    source: input.source ?? 'agent',
    confidence: input.confidence ?? 0.8,
    expiresAt: input.expiresAt,
    conflictsWith: input.conflictsWith ?? [],
    pinned: input.pinned === true,
    tenantId: input.tenantId ?? 'default',
  });
}
