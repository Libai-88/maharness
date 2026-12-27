import { randomUUID } from 'node:crypto';
import { memoryFail as fail } from './errors';
import type { ForgetKeepOptions, ForgetQueueListResult, ForgetScanOptions, MemoryForgetItem } from './forget-types';
import type { MemoryGovernancePolicy } from './governance-types';
import { MAX_FORGET_ITEMS_PER_TENANT } from './governance-store';
import type { MemoryRuntime } from './runtime';
import { isFactActive, type MemoryFact } from './schema';

export interface ForgetScanResult {
  items: MemoryForgetItem[];
  created: number;
  updated: number;
}

interface ForgetCandidate {
  fact: MemoryFact;
  reason: MemoryForgetItem['reason'];
  score: number;
}

const DAY_MS = 86_400_000;

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, Math.round(n * 1000) / 1000));
}

function forgetReasonOf(
  fact: MemoryFact,
  policy: MemoryGovernancePolicy,
  options: ForgetScanOptions,
  now: number,
): ForgetCandidate | undefined {
  if (fact.pinned) return undefined;
  if (fact.expiresAt !== undefined && fact.expiresAt <= now) {
    if (options.includeExpired === false) return undefined;
    return { fact, reason: 'expired', score: 1 };
  }
  if (!isFactActive(fact, now)) return undefined;
  if (fact.confidence < policy.lowConfidence) {
    return { fact, reason: 'low_confidence', score: clamp01(0.55 + (policy.lowConfidence - fact.confidence) * 0.8) };
  }
  const ageDays = (now - fact.ts) / DAY_MS;
  const staleDays = options.staleDays ?? policy.staleDays;
  if (ageDays >= staleDays) {
    return { fact, reason: 'stale', score: clamp01(0.4 + Math.min(0.45, ageDays / (staleDays * 4)) + (1 - fact.confidence) * 0.15) };
  }
  return undefined;
}

function cleanOrphans(runtime: MemoryRuntime, tenantId: string): void {
  const factIds = new Set(runtime.facts.filter((fact) => fact.tenantId === tenantId).map((fact) => fact.id));
  for (let i = runtime.forgetQueue.length - 1; i >= 0; i--) {
    const item = runtime.forgetQueue[i];
    if (item && item.tenantId === tenantId && !factIds.has(item.factId)) runtime.forgetQueue.splice(i, 1);
  }
}

function upsertForgetItem(
  runtime: MemoryRuntime,
  candidate: ForgetCandidate,
  tenantId: string,
  now: number,
): { item: MemoryForgetItem; created: boolean } {
  const items = runtime.forgetQueue.filter((item) => item.tenantId === tenantId);
  const existing = items.find((item) => item.factId === candidate.fact.id);
  if (existing) {
    if (existing.status === 'pending') {
      existing.reason = candidate.reason;
      existing.score = candidate.score;
      existing.factText = candidate.fact.text;
      existing.updatedAt = now;
      return { item: existing, created: false };
    }
    if (existing.status === 'kept' && existing.reviewAt > now) return { item: existing, created: false };
    if (existing.status === 'forgotten' && !isFactActive(candidate.fact, now)) return { item: existing, created: false };
    existing.status = 'pending';
    existing.reason = candidate.reason;
    existing.score = candidate.score;
    existing.factText = candidate.fact.text;
    existing.updatedAt = now;
    existing.reviewAt = now;
    delete existing.forgottenAt;
    delete existing.keptAt;
    return { item: existing, created: false };
  }
  const item: MemoryForgetItem = {
    id: `forget-${randomUUID()}`,
    tenantId,
    factId: candidate.fact.id,
    factText: candidate.fact.text,
    reason: candidate.reason,
    score: candidate.score,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    reviewAt: now,
  };
  runtime.forgetQueue.push(item);
  return { item, created: true };
}

/** 扫描可遗忘事实并写入人工确认队列（默认只建议、不自动遗忘）。 */
export function scanForgetQueue(runtime: MemoryRuntime, tenantId: string, options: ForgetScanOptions, now: number): ForgetScanResult {
  cleanOrphans(runtime, tenantId);
  const candidates = runtime.facts
    .filter((fact) => fact.tenantId === tenantId)
    .map((fact) => forgetReasonOf(fact, runtime.policy, options, now))
    .filter((candidate): candidate is ForgetCandidate => !!candidate)
    .sort((a, b) => b.score - a.score);
  const touched: MemoryForgetItem[] = [];
  let created = 0;
  let updated = 0;
  let tenantCount = runtime.forgetQueue.filter((item) => item.tenantId === tenantId).length;
  for (const candidate of candidates) {
    const existing = runtime.forgetQueue.find((item) => item.tenantId === tenantId && item.factId === candidate.fact.id);
    if (!existing && tenantCount >= MAX_FORGET_ITEMS_PER_TENANT) continue;
    const result = upsertForgetItem(runtime, candidate, tenantId, now);
    if (result.created) {
      created += 1;
      tenantCount += 1;
    } else if (result.item.status === 'pending') updated += 1;
    touched.push(result.item);
  }
  return { items: touched.length ? touched : listForgetItems(runtime, tenantId).items, created, updated };
}

export function listForgetItems(runtime: MemoryRuntime, tenantId: string): ForgetQueueListResult {
  const factIds = new Set(runtime.facts.filter((fact) => fact.tenantId === tenantId).map((fact) => fact.id));
  const items = runtime.forgetQueue
    .filter((item) => item.tenantId === tenantId && factIds.has(item.factId))
    .sort((a, b) => {
      const rank = (item: MemoryForgetItem) => (item.status === 'pending' ? 0 : 1);
      return rank(a) - rank(b) || b.score - a.score || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
    });
  const stats = { pending: 0, kept: 0, forgotten: 0 };
  for (const item of items) stats[item.status] += 1;
  return { items, total: items.length, stats };
}

function requireForgetItem(runtime: MemoryRuntime, tenantId: string, id: string): MemoryForgetItem {
  const item = runtime.forgetQueue.find((entry) => entry.id === id && entry.tenantId === tenantId);
  if (!item) throw fail(404, 'MEMORY_FORGET_ITEM_NOT_FOUND', '遗忘队列条目不存在');
  if (item.status !== 'pending') throw fail(409, 'MEMORY_FORGET_ALREADY_REVIEWED', '该遗忘条目已处理，请刷新队列');
  return item;
}

export function keepForgetItem(
  runtime: MemoryRuntime,
  tenantId: string,
  id: string,
  options: ForgetKeepOptions,
  now: number,
): MemoryForgetItem {
  const item = requireForgetItem(runtime, tenantId, id);
  const snoozeDays = options.snoozeDays ?? 30;
  if (!Number.isFinite(snoozeDays) || snoozeDays < 1 || snoozeDays > 3650) {
    throw fail(400, 'MEMORY_INVALID_FORGET_KEEP', '保留时长需在 1 到 3650 天之间');
  }
  item.status = 'kept';
  item.keptAt = now;
  item.updatedAt = now;
  item.reviewAt = now + Math.trunc(snoozeDays) * DAY_MS;
  return item;
}

export function forgetQueueItem(
  runtime: MemoryRuntime,
  tenantId: string,
  id: string,
  now: number,
): { item: MemoryForgetItem; fact: MemoryFact } {
  const item = requireForgetItem(runtime, tenantId, id);
  const fact = runtime.facts.find((entry) => entry.id === item.factId && entry.tenantId === tenantId);
  if (!fact) {
    runtime.forgetQueue.splice(runtime.forgetQueue.indexOf(item), 1);
    throw fail(404, 'MEMORY_NOT_FOUND', '遗忘目标记忆不存在');
  }
  if (fact.revokedAt === undefined) fact.revokedAt = now;
  delete runtime.vectors[fact.id];
  item.status = 'forgotten';
  item.forgottenAt = now;
  item.updatedAt = now;
  item.factText = fact.text;
  return { item, fact };
}
