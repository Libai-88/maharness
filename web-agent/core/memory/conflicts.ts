import { memoryAdminHelpers as h } from './admin-helpers';
import type { MemoryFactView } from './admin-types';
import { inspectMemoryText } from './privacy';
import { FACT_TEXT_MAX, type MemoryRuntime } from './runtime';
import type { MemoryFact } from './schema';

const { fail, viewFact } = h;

export type MemoryConflictAction = 'keep_a' | 'keep_b' | 'merge' | 'dismiss';
const ACTIONS: MemoryConflictAction[] = ['keep_a', 'keep_b', 'merge', 'dismiss'];

export interface MemoryConflictItem {
  id: string;
  a: MemoryFactView;
  b: MemoryFactView;
}

export interface MemoryConflictList {
  conflicts: MemoryConflictItem[];
  count: number;
}

export interface ParsedConflictResolve {
  action: MemoryConflictAction;
  aId: string;
  bId: string;
  text?: string;
}

export function listMemoryConflicts(runtime: MemoryRuntime, tenantId: string, now: number): MemoryConflictList {
  const facts = runtime.facts.filter((fact) => fact.tenantId === tenantId);
  const byId = new Map(facts.map((fact) => [fact.id, fact]));
  const seen = new Set<string>();
  const conflicts: MemoryConflictItem[] = [];
  for (const fact of facts) {
    for (const otherId of fact.conflictsWith) {
      if (otherId === fact.id) continue;
      const other = byId.get(otherId);
      if (!other) continue;
      const sorted = [fact.id, otherId].sort();
      const pairKey = `${sorted[0]}\u0000${sorted[1]}`;
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      if (fact.revokedAt !== undefined || other.revokedAt !== undefined) continue;
      const a = fact.ts >= other.ts ? fact : other;
      const b = a === fact ? other : fact;
      conflicts.push({ id: `${a.id}:${b.id}`, a: viewFact(a, now), b: viewFact(b, now) });
    }
  }
  conflicts.sort((left, right) => Math.max(right.a.ts, right.b.ts) - Math.max(left.a.ts, left.b.ts) || left.id.localeCompare(right.id));
  return { conflicts, count: conflicts.length };
}

function parseConflictIds(raw: Record<string, unknown>): { aId: string; bId: string } {
  const aId = typeof raw.aId === 'string' ? raw.aId.trim() : '';
  const bId = typeof raw.bId === 'string' ? raw.bId.trim() : '';
  if (!aId || !bId || aId === bId) throw fail(400, 'MEMORY_INVALID_CONFLICT_ACTION', '冲突处理需要提供两条不同的记忆 ID');
  if (aId.length > 64 || bId.length > 64) throw fail(400, 'MEMORY_INVALID_CONFLICT_ACTION', '冲突记忆 ID 过长');
  return { aId, bId };
}

function parseMergeText(raw: Record<string, unknown>): string {
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  if (!text) throw fail(400, 'MEMORY_INVALID_MERGE_TEXT', '合并冲突需要提供合并后的记忆正文');
  if (text.length > FACT_TEXT_MAX) throw fail(400, 'MEMORY_INVALID_MERGE_TEXT', `合并后的记忆正文不能超过 ${FACT_TEXT_MAX} 字`);
  if (inspectMemoryText(text).sensitive) {
    throw fail(422, 'MEMORY_SENSITIVE', '合并后的记忆正文疑似包含凭据或私钥，已拒绝保存');
  }
  return text;
}

export function parseConflictResolveInput(input: unknown): ParsedConflictResolve {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw fail(400, 'MEMORY_INVALID_CONFLICT_ACTION', '冲突处理参数格式无效');
  }
  const raw = input as Record<string, unknown>;
  const { aId, bId } = parseConflictIds(raw);
  const action = raw.action;
  if (typeof action !== 'string' || !ACTIONS.includes(action as MemoryConflictAction)) {
    throw fail(400, 'MEMORY_INVALID_CONFLICT_ACTION', '冲突处理方式无效：可选 keep_a、keep_b、merge 或 dismiss');
  }
  const parsed: ParsedConflictResolve = { action: action as MemoryConflictAction, aId, bId };
  if (parsed.action !== 'merge') return parsed;
  parsed.text = parseMergeText(raw);
  return parsed;
}

function requireConflictPair(runtime: MemoryRuntime, tenantId: string, aId: string, bId: string): [MemoryFact, MemoryFact] {
  const find = (id: string) => runtime.facts.find((fact) => fact.id === id && fact.tenantId === tenantId);
  const a = find(aId);
  const b = find(bId);
  if (!a || !b) throw fail(404, 'MEMORY_NOT_FOUND', '冲突记忆不存在');
  if (!a.conflictsWith.includes(b.id) && !b.conflictsWith.includes(a.id)) {
    throw fail(409, 'MEMORY_CONFLICT_NOT_FOUND', '这两条记忆之间没有待解决的冲突引用');
  }
  return [a, b];
}

function stripReference(runtime: MemoryRuntime, targetId: string): void {
  for (const fact of runtime.facts) {
    if (fact.conflictsWith.includes(targetId)) fact.conflictsWith = fact.conflictsWith.filter((id) => id !== targetId);
  }
}

function retireFact(runtime: MemoryRuntime, fact: MemoryFact, now: number): void {
  stripReference(runtime, fact.id);
  fact.conflictsWith = [];
  if (fact.revokedAt === undefined) fact.revokedAt = now;
  delete runtime.vectors[fact.id];
}

function transferConflictLinks(runtime: MemoryRuntime, tenantId: string, survivor: MemoryFact, targets: string[]): void {
  for (const targetId of targets) {
    if (targetId === survivor.id) continue;
    const target = runtime.facts.find((fact) => fact.id === targetId && fact.tenantId === tenantId);
    if (!target) continue;
    if (!survivor.conflictsWith.includes(target.id)) survivor.conflictsWith.push(target.id);
    if (!target.conflictsWith.includes(survivor.id)) target.conflictsWith.push(survivor.id);
  }
}

function chooseSurvivor(a: MemoryFact, b: MemoryFact): MemoryFact {
  if (a.revokedAt === undefined) return a;
  if (b.revokedAt === undefined) return b;
  return a;
}

function mergedExpiry(survivor: MemoryFact, loser: MemoryFact): number | undefined {
  if (survivor.expiresAt === undefined || loser.expiresAt === undefined) return survivor.expiresAt;
  return Math.max(survivor.expiresAt, loser.expiresAt);
}

function mergeTextInto(
  runtime: MemoryRuntime,
  survivor: MemoryFact,
  a: MemoryFact,
  b: MemoryFact,
  text: string,
  vector: number[] | undefined,
): void {
  if (survivor.text !== text) {
    survivor.text = text;
    delete runtime.vectors[survivor.id];
    if (vector) runtime.vectors[survivor.id] = vector;
  }
  survivor.confidence = Math.max(a.confidence, b.confidence);
  survivor.pinned = a.pinned || b.pinned;
}

function mergePair(
  runtime: MemoryRuntime,
  tenantId: string,
  a: MemoryFact,
  b: MemoryFact,
  parsed: ParsedConflictResolve,
  vector: number[] | undefined,
  now: number,
): { survivor: MemoryFact; loser: MemoryFact } {
  const survivor = chooseSurvivor(a, b);
  const loser = survivor === a ? b : a;
  const transfer = [...survivor.conflictsWith, ...loser.conflictsWith].filter((id) => id !== a.id && id !== b.id);
  retireFact(runtime, loser, now);
  mergeTextInto(runtime, survivor, a, b, parsed.text as string, vector);
  survivor.ts = now;
  const expiresAt = mergedExpiry(survivor, loser);
  if (expiresAt !== undefined) survivor.expiresAt = expiresAt;
  transferConflictLinks(runtime, tenantId, survivor, transfer);
  return { survivor, loser };
}

export interface ConflictResolveResult {
  action: MemoryConflictAction;
  a: MemoryFactView;
  b: MemoryFactView;
  survivorId?: string;
  retiredId?: string;
}

export function applyConflictResolution(
  runtime: MemoryRuntime,
  tenantId: string,
  parsed: ParsedConflictResolve,
  vector: number[] | undefined,
  now: number,
): ConflictResolveResult {
  const [a, b] = requireConflictPair(runtime, tenantId, parsed.aId, parsed.bId);
  if (parsed.action === 'dismiss') {
    a.conflictsWith = a.conflictsWith.filter((id) => id !== b.id);
    b.conflictsWith = b.conflictsWith.filter((id) => id !== a.id);
    return { action: parsed.action, a: viewFact(a, now), b: viewFact(b, now) };
  }
  if (parsed.action === 'merge') {
    const merged = mergePair(runtime, tenantId, a, b, parsed, vector, now);
    return {
      action: parsed.action,
      a: viewFact(a, now),
      b: viewFact(b, now),
      survivorId: merged.survivor.id,
      retiredId: merged.loser.id,
    };
  }
  const survivor = parsed.action === 'keep_a' ? a : b;
  const loser = survivor === a ? b : a;
  retireFact(runtime, loser, now);
  return {
    action: parsed.action,
    a: viewFact(a, now),
    b: viewFact(b, now),
    survivorId: survivor.id,
    retiredId: loser.id,
  };
}
