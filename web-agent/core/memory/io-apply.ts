import { randomUUID } from 'node:crypto';
import { memoryAdminHelpers as h } from './admin-helpers';
import type { MemoryFactView } from './admin-types';
import type { MemoryExportBlock, MemoryExportFact } from './io-types';
import type { MemoryImportItem, MemoryImportPlan, MemoryImportSummary } from './io-plan';
import { buildFact, type MemoryFact } from './schema';
import type { MemoryRuntime } from './runtime';

const { fail } = h;

function findFact(runtime: MemoryRuntime, tenantId: string, id: string): MemoryFact | undefined {
  return runtime.facts.find((fact) => fact.id === id && fact.tenantId === tenantId);
}

function mergeExpiry(existing?: number, incoming?: number): number | undefined {
  if (existing === undefined) return incoming;
  if (incoming === undefined) return existing;
  return Math.max(existing, incoming);
}

function applyFactDates(target: MemoryFact, incoming: MemoryExportFact): void {
  if (incoming.expiresAt === undefined) delete target.expiresAt;
  else target.expiresAt = incoming.expiresAt;
  if (incoming.revokedAt === undefined) delete target.revokedAt;
  else target.revokedAt = incoming.revokedAt;
}

function replaceFact(
  runtime: MemoryRuntime,
  target: MemoryFact,
  incoming: MemoryExportFact,
  resolveVector: (text: string) => number[] | undefined,
): void {
  if (target.text !== incoming.text) {
    target.text = incoming.text;
    delete runtime.vectors[target.id];
  }
  target.ts = incoming.ts;
  target.source = incoming.source;
  target.confidence = incoming.confidence;
  target.pinned = incoming.pinned;
  applyFactDates(target, incoming);
  const vector = resolveVector(target.text);
  if (vector) runtime.vectors[target.id] = vector;
}

function mergeFactInto(target: MemoryFact, incoming: MemoryExportFact): void {
  target.pinned = target.pinned || incoming.pinned;
  target.confidence = Math.max(target.confidence, incoming.confidence);
  target.ts = Math.max(target.ts, incoming.ts);
  const expiresAt = mergeExpiry(target.expiresAt, incoming.expiresAt);
  if (expiresAt !== undefined) target.expiresAt = expiresAt;
}

function createImportedFact(runtime: MemoryRuntime, tenantId: string, id: string, incoming: MemoryExportFact): MemoryFact {
  const fact = buildFact(id, incoming.text, incoming.ts, {
    source: incoming.source,
    confidence: incoming.confidence,
    ...(incoming.expiresAt !== undefined ? { expiresAt: incoming.expiresAt } : {}),
    pinned: incoming.pinned,
    conflictsWith: [],
    tenantId,
  });
  if (incoming.revokedAt !== undefined) fact.revokedAt = incoming.revokedAt;
  runtime.facts.push(fact);
  return fact;
}

function applyFactItem(
  runtime: MemoryRuntime,
  tenantId: string,
  item: MemoryImportItem,
  mapping: Map<string, string>,
  resolveVector: (text: string) => number[] | undefined,
  summary: MemoryImportSummary,
): void {
  const incoming = item.incoming as MemoryExportFact;
  const existing = item.existing
    ? findFact(runtime, tenantId, (item.existing as MemoryFactView).id)
    : findFact(runtime, tenantId, incoming.id);
  if (item.action === 'skip') {
    summary.skipped += 1;
    if (existing) mapping.set(incoming.id, existing.id);
    return;
  }
  if (item.action === 'add_as_copy') {
    const id = randomUUID();
    createImportedFact(runtime, tenantId, id, incoming);
    mapping.set(incoming.id, id);
    summary.added += 1;
    return;
  }
  if (item.action === 'add') {
    createImportedFact(runtime, tenantId, incoming.id, incoming);
    mapping.set(incoming.id, incoming.id);
    summary.added += 1;
    return;
  }
  if (!existing) throw fail(409, 'MEMORY_IMPORT_STATE_CHANGED', '记忆在导入预览后发生变化，请重新预览');
  mapping.set(incoming.id, existing.id);
  if (item.action === 'replace') {
    replaceFact(runtime, existing, incoming, resolveVector);
    summary.replaced += 1;
  } else {
    mergeFactInto(existing, incoming);
    summary.merged += 1;
  }
}

function linkFactConflict(runtime: MemoryRuntime, tenantId: string, fact: MemoryFact, targetId: string): void {
  if (targetId === fact.id) return;
  const target = findFact(runtime, tenantId, targetId);
  if (!target) return;
  if (!fact.conflictsWith.includes(target.id)) fact.conflictsWith.push(target.id);
  if (!target.conflictsWith.includes(fact.id)) target.conflictsWith.push(fact.id);
}

function applyDeclaredConflicts(runtime: MemoryRuntime, tenantId: string, items: MemoryImportItem[], mapping: Map<string, string>): void {
  for (const item of items) {
    if (item.type !== 'fact' || item.action === 'skip') continue;
    const actualId = mapping.get(item.key);
    if (!actualId) continue;
    const fact = findFact(runtime, tenantId, actualId);
    if (!fact) continue;
    const incoming = item.incoming as MemoryExportFact;
    for (const target of incoming.conflictsWith) {
      const direct = findFact(runtime, tenantId, target);
      const targetId = direct ? direct.id : (mapping.get(target) ?? target);
      linkFactConflict(runtime, tenantId, fact, targetId);
    }
  }
}

function applyBlockItem(runtime: MemoryRuntime, tenantId: string, item: MemoryImportItem, now: number, summary: MemoryImportSummary): void {
  const incoming = item.incoming as MemoryExportBlock;
  const key = runtime.blockKey(tenantId, incoming.name);
  if (item.action === 'add') {
    runtime.blocks[key] = { content: incoming.content, ts: incoming.ts };
    summary.blocksAdded += 1;
  } else if (item.action === 'replace') {
    runtime.blocks[key] = { content: incoming.content, ts: incoming.ts || now };
    summary.blocksReplaced += 1;
  } else {
    summary.skipped += 1;
  }
}

function attachVectors(
  runtime: MemoryRuntime,
  tenantId: string,
  items: MemoryImportItem[],
  mapping: Map<string, string>,
  resolveVector: (text: string) => number[] | undefined,
): void {
  for (const item of items) {
    if (item.type !== 'fact') continue;
    if (item.action !== 'add' && item.action !== 'add_as_copy' && item.action !== 'replace') continue;
    const actualId = mapping.get(item.key);
    if (!actualId) continue;
    const fact = findFact(runtime, tenantId, actualId);
    const embedding = resolveVector((item.incoming as MemoryExportFact).text);
    if (fact && embedding) runtime.vectors[fact.id] = embedding;
  }
}

export function applyMemoryImport(
  runtime: MemoryRuntime,
  tenantId: string,
  plan: MemoryImportPlan,
  resolveVector: (text: string) => number[] | undefined,
  now: number,
): MemoryImportSummary {
  if (plan.quota.exceeded) {
    throw fail(
      409,
      'MEMORY_LIMIT_REACHED',
      `导入后将超出容量上限（记忆 ${plan.quota.factsAfter}/${plan.quota.factLimit}，核心块 ${plan.quota.blocksAfter}/${plan.quota.blockLimit}），请减少导入内容或调整冲突项处理方式`,
    );
  }
  const summary: MemoryImportSummary = {
    format: plan.format,
    added: 0,
    replaced: 0,
    merged: 0,
    skipped: 0,
    blocksAdded: 0,
    blocksReplaced: 0,
  };
  const mapping = new Map<string, string>();
  for (const item of plan.items) {
    if (item.type === 'fact') applyFactItem(runtime, tenantId, item, mapping, resolveVector, summary);
  }
  attachVectors(runtime, tenantId, plan.items, mapping, resolveVector);
  applyDeclaredConflicts(runtime, tenantId, plan.items, mapping);
  for (const item of plan.items) {
    if (item.type === 'block') applyBlockItem(runtime, tenantId, item, now, summary);
  }
  return summary;
}
