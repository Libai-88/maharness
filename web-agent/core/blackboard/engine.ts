/** core/blackboard/engine.ts —— 黑板存储、TTL 过期清理与冲突写策略（overwrite/lww/merge/keep-both）。 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Entry {
  value: unknown;
  tags?: string[];
  updatedAt: number;
  expiresAt?: number;
}

export type BlackboardWriteStrategy = 'overwrite' | 'lww' | 'merge' | 'keep-both';

export interface BlackboardPutOptions {
  ttlMs?: number;
  strategy?: BlackboardWriteStrategy;
  source?: string;
  /** LWW/乐观并发：仅当当前条目 updatedAt 等于该值时允许覆盖。 */
  expectedUpdatedAt?: number;
}

export interface BlackboardPutResult {
  key: string;
  bytes: number;
  updatedAt: number;
  applied: boolean;
  merged?: boolean;
  expiresAt?: number;
  ignoredReason?: 'stale_lww';
}

export type Board = Record<string, Entry>;
export type Data = Record<string, Board>;

export const MAX_SESSIONS = 50;
export const MAX_ENTRIES = 200;
export const MAX_VALUE_CHARS = 20_000;
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface BlackboardEntry {
  value: unknown;
  tags?: string[];
  updatedAt: number;
  expiresAt?: number;
}

export interface BlackboardService {
  put(
    sessionId: string,
    key: string,
    value: unknown,
    tags?: string[],
    tenantId?: string,
    options?: BlackboardPutOptions,
  ): BlackboardPutResult;
  get(sessionId: string, key: string, tenantId?: string, now?: number): BlackboardEntry | undefined;
  list(
    sessionId: string,
    prefix?: string,
    tenantId?: string,
    now?: number,
  ): { key: string; tags?: string[]; updatedAt: number; expiresAt?: number }[];
  delete(sessionId: string, key: string, tenantId?: string): boolean;
  purgeExpired(tenantId?: string, now?: number): { removed: number };
}

function isExpired(entry: Entry, now: number): boolean {
  return typeof entry.expiresAt === 'number' && entry.expiresAt <= now;
}

function purgeBoard(board: Board, now: number): number {
  let removed = 0;
  for (const [key, entry] of Object.entries(board)) {
    if (!isExpired(entry, now)) continue;
    delete board[key];
    removed++;
  }
  return removed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function mergeValues(existing: unknown, incoming: unknown): unknown {
  if (isPlainObject(existing) && isPlainObject(incoming)) return { ...existing, ...incoming };
  if (Array.isArray(existing) && Array.isArray(incoming)) return [...existing, ...incoming];
  return incoming;
}

/** 租户 + 会话联合作用域；旧数据没有租户前缀时按 default 迁移。 */
function scopeKey(tenantId: string | undefined, sessionId: string | undefined): string {
  return `${String(tenantId || 'default')}\u0000${String(sessionId || '_default')}`;
}

function normalizeEntry(entry: unknown): Entry | undefined {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
  const item = entry as Record<string, unknown>;
  if (typeof item.updatedAt !== 'number') return undefined;
  const tags = Array.isArray(item.tags) ? { tags: item.tags.filter((tag): tag is string => typeof tag === 'string') } : {};
  const expires = typeof item.expiresAt === 'number' ? { expiresAt: item.expiresAt } : {};
  return { value: item.value, ...tags, updatedAt: item.updatedAt, ...expires };
}

function normalizeBoard(board: unknown): Board | undefined {
  if (!board || typeof board !== 'object' || Array.isArray(board)) return undefined;
  const normalized: Board = Object.create(null) as Board;
  for (const [key, entry] of Object.entries(board as Record<string, unknown>)) {
    const item = normalizeEntry(entry);
    if (item) normalized[key] = item;
  }
  return normalized;
}

function load(file: string): Data {
  try {
    if (!existsSync(file)) return {};
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const migrated: Data = {};
    for (const [sessionId, rawBoard] of Object.entries(raw as Record<string, unknown>)) {
      const board = normalizeBoard(rawBoard);
      if (!board) continue;
      const key = sessionId.includes('\u0000') ? sessionId : `default\u0000${sessionId}`;
      migrated[key] = board;
    }
    return migrated;
  } catch {
    return {};
  }
}

function save(file: string, data: Data): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    renameSync(tmp, file);
  } catch {
    /* 持久化失败不阻断对话 */
  }
}

function trimBoard(board: Board): void {
  const entries = Object.entries(board).sort((a, b) => a[1].updatedAt - b[1].updatedAt);
  for (const [key] of entries.slice(0, Math.max(0, entries.length - MAX_ENTRIES))) delete board[key];
}

function validateKey(key: unknown): string {
  const normalizedKey = String(key ?? '').trim();
  if (!normalizedKey) throw new Error('缺少 key');
  if (normalizedKey === '__proto__' || normalizedKey === 'constructor' || normalizedKey === 'prototype')
    throw new Error('key 不能使用保留字');
  return normalizedKey;
}

interface WriteTarget {
  stale?: BlackboardPutResult;
  targetKey: string;
  nextValue: unknown;
  merged: boolean;
  expiresAt?: number;
}

function resolveWriteTarget(board: Board, normalizedKey: string, value: unknown, options: BlackboardPutOptions, now: number): WriteTarget {
  const strategy = options.strategy ?? 'overwrite';
  const ttlMs = options.ttlMs === undefined ? undefined : Math.max(1, Math.min(MAX_TTL_MS, Math.floor(options.ttlMs)));
  const expiresAt = ttlMs === undefined ? undefined : now + ttlMs;
  const existing = board[normalizedKey];
  if (existing && strategy === 'lww' && options.expectedUpdatedAt !== undefined && existing.updatedAt !== options.expectedUpdatedAt) {
    return {
      stale: {
        key: normalizedKey,
        bytes: JSON.stringify(existing.value).length,
        updatedAt: existing.updatedAt,
        applied: false,
        ignoredReason: 'stale_lww',
        ...(existing.expiresAt !== undefined ? { expiresAt: existing.expiresAt } : {}),
      },
      targetKey: normalizedKey,
      nextValue: value,
      merged: false,
      expiresAt,
    };
  }
  let targetKey = normalizedKey;
  if (existing && strategy === 'keep-both') {
    let suffix = now.toString(36);
    let n = 1;
    while (board[`${normalizedKey}#${suffix}`]) suffix = `${now.toString(36)}-${n++}`;
    targetKey = `${normalizedKey}#${suffix}`;
  }
  const merged = !!existing && strategy === 'merge';
  return { targetKey, nextValue: merged ? mergeValues(existing.value, value) : value, merged, expiresAt };
}

function writeEntry(
  board: Board,
  normalizedKey: string,
  value: unknown,
  tags: string[] | undefined,
  options: BlackboardPutOptions,
  now: number,
): BlackboardPutResult {
  const target = resolveWriteTarget(board, normalizedKey, value, options, now);
  if (target.stale) return target.stale;
  const serialized = JSON.stringify(target.nextValue);
  if (serialized === undefined) throw new Error('value 必须是可序列化的 JSON 值');
  if (serialized.length > MAX_VALUE_CHARS) throw new Error(`value 过长（${serialized.length} > ${MAX_VALUE_CHARS} 字符）`);
  const existing = board[normalizedKey];
  const mergedTags = target.merged && existing?.tags ? [...new Set([...existing.tags, ...(Array.isArray(tags) ? tags : [])])] : tags;
  board[target.targetKey] = {
    value: target.nextValue,
    ...(Array.isArray(mergedTags) ? { tags: mergedTags.filter((tag): tag is string => typeof tag === 'string') } : {}),
    updatedAt: now,
    ...(target.expiresAt !== undefined ? { expiresAt: target.expiresAt } : {}),
  };
  return {
    key: target.targetKey,
    bytes: serialized.length,
    updatedAt: now,
    applied: true,
    ...(target.merged ? { merged: true } : {}),
    ...(target.expiresAt !== undefined ? { expiresAt: target.expiresAt } : {}),
  };
}

function trimSessions(data: Data): void {
  if (Object.keys(data).length <= MAX_SESSIONS) return;
  const oldest = Object.entries(data).sort((a, b) => {
    const latest = (candidate: Board) => Math.max(0, ...Object.values(candidate).map((entry) => entry.updatedAt));
    return latest(a[1]) - latest(b[1]);
  })[0]?.[0];
  if (oldest) delete data[oldest];
}

interface StoreCtx {
  data: Data;
  getBoard: (sessionId: string, tenantId?: string) => Board;
  persist: () => void;
}

function putValue(
  ctx: StoreCtx,
  sessionId: string,
  key: string,
  value: unknown,
  tags?: string[],
  tenantId?: string,
  options: BlackboardPutOptions = {},
): BlackboardPutResult {
  const normalizedKey = validateKey(key);
  const now = Date.now();
  const board = ctx.getBoard(sessionId, tenantId);
  if (purgeBoard(board, now) > 0) ctx.persist();
  const result = writeEntry(board, normalizedKey, value, tags, options, now);
  if (!result.applied) return result;
  trimBoard(board);
  trimSessions(ctx.data);
  ctx.persist();
  return result;
}

function getValue(ctx: StoreCtx, sessionId: string, key: string, tenantId?: string, now = Date.now()): BlackboardEntry | undefined {
  const board = ctx.getBoard(sessionId, tenantId);
  const entry = board[String(key ?? '')];
  if (!entry) return undefined;
  if (!isExpired(entry, now)) return entry;
  delete board[String(key ?? '')];
  ctx.persist();
  return undefined;
}

function listValues(ctx: StoreCtx, sessionId: string, prefix = '', tenantId?: string, now = Date.now()) {
  const board = ctx.getBoard(sessionId, tenantId);
  if (purgeBoard(board, now) > 0) ctx.persist();
  return Object.entries(board)
    .filter(([key]) => !prefix || key.startsWith(prefix))
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, 50)
    .map(([key, entry]) => ({
      key,
      tags: entry.tags,
      updatedAt: entry.updatedAt,
      ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}),
    }));
}

function purgeExpiredValues(ctx: StoreCtx, tenantId?: string, now = Date.now()): { removed: number } {
  let removed = 0;
  for (const [scope, board] of Object.entries(ctx.data)) {
    if (tenantId && !scope.startsWith(`${tenantId}\u0000`)) continue;
    removed += purgeBoard(board, now);
  }
  if (removed > 0) ctx.persist();
  return { removed };
}

function deleteValue(ctx: StoreCtx, sessionId: string, key: string, tenantId?: string): boolean {
  const board = ctx.getBoard(sessionId, tenantId);
  if (!(String(key ?? '') in board)) return false;
  delete board[String(key ?? '')];
  ctx.persist();
  return true;
}

/** 构建绑定到具体文件的共享黑板服务。 */
export function createBlackboardService(file: string): { service: BlackboardService; sessionCount: () => number } {
  const data = load(file);
  const ctx: StoreCtx = {
    data,
    getBoard: (sessionId, tenantId) => {
      const key = scopeKey(tenantId, sessionId);
      data[key] ??= Object.create(null) as Board;
      return data[key] as Board;
    },
    persist: () => save(file, data),
  };
  const service: BlackboardService = {
    put: (sessionId, key, value, tags, tenantId, options) => putValue(ctx, sessionId, key, value, tags, tenantId, options),
    get: (sessionId, key, tenantId, now) => getValue(ctx, sessionId, key, tenantId, now),
    list: (sessionId, prefix, tenantId, now) => listValues(ctx, sessionId, prefix, tenantId, now),
    delete: (sessionId, key, tenantId) => deleteValue(ctx, sessionId, key, tenantId),
    purgeExpired: (tenantId, now) => purgeExpiredValues(ctx, tenantId, now),
  };
  return { service, sessionCount: () => Object.keys(data).length };
}
