import { inspectMemoryText } from './privacy';
import type { MemoryFact, MemorySource } from './schema';
import type {
  MemoryBlockView,
  MemoryFactCreateInput,
  MemoryFactFilter,
  MemoryFactPatch,
  MemoryFactStatus,
  MemoryFactView,
  MemoryListQuery,
  MemoryStats,
  ParsedFactPatch,
} from './admin-types';
import {
  BLOCK_CONTENT_MAX,
  BLOCK_NAME_MAX,
  FACT_TEXT_MAX,
  MAX_BLOCKS_PER_TENANT,
  MAX_FACTS_PER_TENANT,
  MemoryRuntimeError,
  type MemoryRuntime,
} from './runtime';

const SOURCES: MemorySource[] = ['user', 'agent', 'tool', 'import', 'system'];
const FILTERS: MemoryFactFilter[] = ['all', 'active', 'pinned', 'expired', 'revoked'];

function fail(status: number, code: string, message: string): MemoryRuntimeError {
  return new MemoryRuntimeError(status, code, message);
}

function emptyTenantGuard(tenantId: string): string {
  const normalized = tenantId.trim();
  if (!normalized) throw fail(400, 'MEMORY_TENANT_REQUIRED', '缺少租户标识');
  return normalized;
}

function memoryFactStatus(fact: MemoryFact, now = Date.now()): MemoryFactStatus {
  if (fact.revokedAt !== undefined) return 'revoked';
  if (fact.expiresAt !== undefined && fact.expiresAt <= now) return 'expired';
  return 'active';
}

function viewFact(fact: MemoryFact, now = Date.now()): MemoryFactView {
  return { ...fact, conflictsWith: [...fact.conflictsWith], status: memoryFactStatus(fact, now) };
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function requireText(value: unknown): string {
  if (typeof value !== 'string') throw fail(400, 'MEMORY_INVALID_TEXT', '记忆内容不能为空');
  const text = value.trim();
  if (!text) throw fail(400, 'MEMORY_INVALID_TEXT', '记忆内容不能为空');
  if (text.length > FACT_TEXT_MAX) throw fail(400, 'MEMORY_INVALID_TEXT', `记忆内容不能超过 ${FACT_TEXT_MAX} 字`);
  const privacy = inspectMemoryText(text);
  if (privacy.sensitive) {
    throw fail(422, 'MEMORY_SENSITIVE', `记忆内容疑似包含凭据、私钥或敏感凭据路径（${privacy.reason ?? 'privacy'}），已拒绝保存`);
  }
  return text;
}

function parseSource(value: unknown): MemorySource | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && SOURCES.includes(value as MemorySource)) return value as MemorySource;
  throw fail(400, 'MEMORY_INVALID_SOURCE', '记忆来源无效');
}

function parseConfidence(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return 0.8;
  const confidence = Number(value);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)
    throw fail(400, 'MEMORY_INVALID_CONFIDENCE', '置信度需在 0 到 1 之间');
  return confidence;
}

function parseExpiresAt(value: unknown, now: number): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const expiresAt = Number(value);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) throw fail(400, 'MEMORY_INVALID_EXPIRY', '过期时间必须晚于当前时间');
  return expiresAt;
}

function parsePinned(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw fail(400, 'MEMORY_INVALID_PINNED', '置顶标记必须是布尔值');
  return value;
}

function parseConflictIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 20) throw fail(400, 'MEMORY_INVALID_CONFLICTS', '冲突引用必须是最多 20 个记忆 id');
  const ids: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw fail(400, 'MEMORY_INVALID_CONFLICTS', '冲突引用必须是记忆 id');
    const id = raw.trim();
    if (!id || id.length > 64) throw fail(400, 'MEMORY_INVALID_CONFLICTS', '冲突引用必须是记忆 id');
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function validateConflictTargets(runtime: MemoryRuntime, tenantId: string, ids: string[], selfId?: string): string[] {
  for (const id of ids) {
    if (id === selfId) throw fail(400, 'MEMORY_INVALID_CONFLICTS', '记忆不能与自己冲突');
    if (!runtime.facts.some((fact) => fact.id === id && fact.tenantId === tenantId))
      throw fail(400, 'MEMORY_CONFLICT_NOT_FOUND', `冲突引用的记忆不存在: ${id}`);
  }
  return ids;
}

function stripConflictReference(runtime: MemoryRuntime, factId: string): void {
  for (const fact of runtime.facts) fact.conflictsWith = fact.conflictsWith.filter((id) => id !== factId);
}

function applyConflictLinks(runtime: MemoryRuntime, tenantId: string, fact: MemoryFact, nextIds: string[]): void {
  stripConflictReference(runtime, fact.id);
  fact.conflictsWith = [...nextIds];
  for (const id of nextIds) {
    const target = runtime.facts.find((item) => item.id === id && item.tenantId === tenantId);
    if (target && !target.conflictsWith.includes(fact.id)) target.conflictsWith.push(fact.id);
  }
}

function parseBlockName(value: unknown): string {
  const name = String(value ?? '').trim();
  if (!name) throw fail(400, 'MEMORY_BLOCK_INVALID', '缺少记忆块名称');
  if (name.length > BLOCK_NAME_MAX) throw fail(400, 'MEMORY_BLOCK_INVALID', `记忆块名称不能超过 ${BLOCK_NAME_MAX} 字`);
  return name;
}

function parseBlockContent(value: unknown): string {
  const content = String(value ?? '').trim();
  if (!content) throw fail(400, 'MEMORY_BLOCK_INVALID', '缺少记忆块内容');
  if (content.length > BLOCK_CONTENT_MAX) throw fail(400, 'MEMORY_BLOCK_INVALID', `记忆块内容不能超过 ${BLOCK_CONTENT_MAX} 字`);
  const privacy = inspectMemoryText(content);
  if (privacy.sensitive) throw fail(422, 'MEMORY_SENSITIVE', '核心记忆块疑似包含凭据、私钥或敏感凭据路径，已拒绝保存');
  return content;
}

interface ParsedFactCreate {
  text: string;
  source: MemorySource;
  confidence?: number;
  expiresAt?: number | null;
  pinned: boolean;
  conflictsWith: string[];
}

function parseFactCreate(input: MemoryFactCreateInput, now: number): ParsedFactCreate {
  if (!input || typeof input !== 'object') throw fail(400, 'MEMORY_INVALID_INPUT', '记忆内容格式无效');
  return {
    text: requireText(input.text),
    source: parseSource(input.source) ?? 'user',
    confidence: parseConfidence(input.confidence),
    expiresAt: parseExpiresAt(input.expiresAt, now),
    pinned: parsePinned(input.pinned) ?? false,
    conflictsWith: parseConflictIds(input.conflictsWith) ?? [],
  };
}

function parsePatch(patch: MemoryFactPatch, now: number): ParsedFactPatch {
  const next: ParsedFactPatch = { hasChange: false };
  if (hasOwn(patch, 'text')) {
    next.text = requireText(patch.text);
    next.hasChange = true;
  }
  if (hasOwn(patch, 'confidence')) {
    next.confidence = parseConfidence(patch.confidence);
    next.hasChange = true;
  }
  if (hasOwn(patch, 'expiresAt')) {
    next.expiresAt = parseExpiresAt(patch.expiresAt, now) ?? null;
    next.hasChange = true;
  }
  if (hasOwn(patch, 'pinned')) {
    next.pinned = parsePinned(patch.pinned);
    next.hasChange = true;
  }
  if (hasOwn(patch, 'conflictsWith')) {
    next.conflictsWith = parseConflictIds(patch.conflictsWith) ?? [];
    next.hasChange = true;
  }
  if (hasOwn(patch, 'restore')) {
    if (typeof patch.restore !== 'boolean') throw fail(400, 'MEMORY_INVALID_PATCH', '恢复标记必须是布尔值');
    next.restore = patch.restore;
    next.hasChange = true;
  }
  return next;
}

function applyPatchFields(
  runtime: MemoryRuntime,
  fact: MemoryFact,
  patch: ParsedFactPatch,
  conflicts: string[] | undefined,
  now: number,
): void {
  if (patch.text !== undefined) {
    fact.text = patch.text;
    fact.ts = now;
    delete runtime.vectors[fact.id];
  }
  if (patch.confidence !== undefined) fact.confidence = patch.confidence;
  if (patch.expiresAt === null) delete fact.expiresAt;
  else if (patch.expiresAt !== undefined) fact.expiresAt = patch.expiresAt;
  if (patch.pinned !== undefined) fact.pinned = patch.pinned;
  if (patch.restore) delete fact.revokedAt;
  if (conflicts !== undefined) applyConflictLinks(runtime, fact.tenantId, fact, conflicts);
}

function validateConflicts(runtime: MemoryRuntime, tenantId: string, ids: string[], selfId?: string): string[] {
  return validateConflictTargets(runtime, tenantId, ids, selfId);
}

function linkConflicts(runtime: MemoryRuntime, tenantId: string, fact: MemoryFact, ids: string[]): void {
  applyConflictLinks(runtime, tenantId, fact, ids);
}

function parseBlockFields(nameInput: unknown, contentInput: unknown): { name: string; content: string } {
  return { name: parseBlockName(nameInput), content: parseBlockContent(contentInput) };
}

function parseBlockNameField(value: unknown): string {
  return parseBlockName(value);
}

function normalizeListQuery(query: MemoryListQuery): {
  filter: MemoryFactFilter;
  needle: string;
  offset: number;
  limit?: number;
} {
  const filter = query.filter ?? 'all';
  if (!FILTERS.includes(filter)) throw fail(400, 'MEMORY_INVALID_FILTER', '记忆筛选条件无效');
  return {
    filter,
    needle: typeof query.q === 'string' ? query.q.trim().toLowerCase().slice(0, 100) : '',
    offset: parseOffset(query.offset),
    limit: parseLimit(query.limit),
  };
}

function parseLimit(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_FACTS_PER_TENANT)
    throw fail(400, 'MEMORY_INVALID_PAGINATION', `limit 需为 1-${MAX_FACTS_PER_TENANT} 的整数`);
  return limit;
}

function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0;
  const offset = Number(value);
  if (!Number.isInteger(offset) || offset < 0) throw fail(400, 'MEMORY_INVALID_PAGINATION', 'offset 需为非负整数');
  return offset;
}

function matchesFilter(fact: MemoryFactView, filter: MemoryFactFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'pinned') return fact.status === 'active' && fact.pinned;
  return fact.status === filter;
}

function compareFactViews(a: MemoryFactView, b: MemoryFactView): number {
  return Number(b.pinned) - Number(a.pinned) || b.ts - a.ts;
}

function buildStats(facts: MemoryFactView[], blocks: number): MemoryStats {
  const active = facts.filter((fact) => fact.status === 'active');
  return {
    total: facts.length,
    active: active.length,
    pinned: active.filter((fact) => fact.pinned).length,
    expired: facts.filter((fact) => fact.status === 'expired').length,
    revoked: facts.filter((fact) => fact.status === 'revoked').length,
    blocks,
    limits: {
      factsPerTenant: MAX_FACTS_PER_TENANT,
      blocksPerTenant: MAX_BLOCKS_PER_TENANT,
      factTextMax: FACT_TEXT_MAX,
      blockNameMax: BLOCK_NAME_MAX,
      blockContentMax: BLOCK_CONTENT_MAX,
    },
  };
}

export const memoryAdminHelpers = {
  fail,
  emptyTenantGuard,
  memoryFactStatus,
  viewFact,
  parseFactCreate,
  parsePatch,
  applyPatchFields,
  validateConflicts,
  linkConflicts,
  parseBlockFields,
  parseBlockNameField,
  normalizeListQuery,
  matchesFilter,
  compareFactViews,
  buildStats,
  blockViewList,
};

export function blockViewList(runtime: MemoryRuntime, tenantId: string): MemoryBlockView[] {
  const prefix = `${tenantId}\0`;
  const blocks: MemoryBlockView[] = [];
  for (const [key, block] of Object.entries(runtime.blocks)) {
    if (key.startsWith(prefix)) blocks.push({ name: key.slice(prefix.length), content: block.content, ts: block.ts });
  }
  return blocks.sort((a, b) => b.ts - a.ts);
}
