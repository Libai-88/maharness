import { memoryFail as fail } from './errors';
import type { ForgetKeepOptions, ForgetScanOptions } from './forget-types';
import type { MemoryExtractionMode } from './extract-types';
import type { MemoryCandidateKind, MemoryCandidateQuery, MemoryCandidateStatus, MemoryGovernancePolicy } from './governance-types';
import { normalizePolicy } from './governance-store';

export interface ParsedExtractMessage {
  content: string;
  id?: string;
}

export interface ParsedExtractInput {
  messages: ParsedExtractMessage[];
  sessionId?: string;
  runId?: string;
  autoPromote: boolean;
  mode?: MemoryExtractionMode;
}

export interface ParsedPromoteOptions {
  pinned?: boolean;
  expiresAt?: number;
  confidence?: number;
  auto: boolean;
}

const STATUSES = new Set<MemoryCandidateStatus>(['pending', 'promoted', 'rejected', 'duplicate', 'expired']);
const KINDS = new Set<MemoryCandidateKind>(['preference', 'constraint', 'decision', 'identity', 'fact', 'lesson', 'other']);
const EXTRACT_MODES = new Set<MemoryExtractionMode>(['rule', 'auto', 'llm']);

function asObject(raw: unknown, code: string, message: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail(400, code, message);
  return raw as Record<string, unknown>;
}

function optionalString(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function readMessage(item: unknown): ParsedExtractMessage | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const msg = item as Record<string, unknown>;
  const role = msg.role === undefined ? 'user' : msg.role;
  const context = msg.context && typeof msg.context === 'object' ? (msg.context as Record<string, unknown>) : {};
  if (role !== 'user' || context.source) return undefined;
  if (typeof msg.content !== 'string' || !msg.content.trim()) return undefined;
  const content = msg.content.slice(0, 8000);
  const id = optionalString(msg.id, 64);
  return { content, ...(id ? { id } : {}) };
}

function collectMessages(rawMessages: unknown): ParsedExtractMessage[] {
  if (rawMessages === undefined) return [];
  if (!Array.isArray(rawMessages)) throw fail(400, 'MEMORY_EXTRACT_INVALID', 'messages 必须是数组');
  if (rawMessages.length > 100) throw fail(400, 'MEMORY_EXTRACT_TOO_LARGE', '一次最多抽取 100 条消息');
  const out: ParsedExtractMessage[] = [];
  for (const item of rawMessages) {
    const message = readMessage(item);
    if (message) out.push(message);
  }
  return out;
}

function appendTextMessage(body: Record<string, unknown>, messages: ParsedExtractMessage[]): void {
  if (typeof body.text !== 'string' || !body.text.trim()) return;
  if (body.text.length > 4000) throw fail(400, 'MEMORY_EXTRACT_TOO_LARGE', 'text 不能超过 4000 字');
  messages.push({ content: body.text });
}

export function parseExtractInput(input: unknown): ParsedExtractInput {
  const body = asObject(input, 'MEMORY_EXTRACT_INVALID', '记忆抽取参数格式无效');
  const messages = collectMessages(body.messages);
  appendTextMessage(body, messages);
  if (messages.length === 0) throw fail(400, 'MEMORY_EXTRACT_EMPTY', '请提供待抽取的用户消息或文本');
  if (body.autoPromote !== undefined && typeof body.autoPromote !== 'boolean') {
    throw fail(400, 'MEMORY_EXTRACT_INVALID', 'autoPromote 必须是布尔值');
  }
  const mode = parseExtractMode(body.mode);
  const sessionId = optionalString(body.sessionId, 64);
  const runId = optionalString(body.runId, 64);
  return {
    messages,
    ...(sessionId ? { sessionId } : {}),
    ...(runId ? { runId } : {}),
    autoPromote: body.autoPromote === true,
    ...(mode ? { mode } : {}),
  };
}

function parseExtractMode(value: unknown): MemoryExtractionMode | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !EXTRACT_MODES.has(value as MemoryExtractionMode)) {
    throw fail(400, 'MEMORY_EXTRACT_INVALID', '抽取模式只支持 rule、auto 或 llm');
  }
  return value as MemoryExtractionMode;
}

function paramOrUndefined(value: unknown): unknown {
  return value === '' ? undefined : value;
}

function integerParam(value: unknown, fallback: number, min: number, max: number, message: string): number {
  const clean = paramOrUndefined(value);
  if (clean === undefined) return fallback;
  const parsed = Number(clean);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw fail(400, 'MEMORY_INVALID_PAGINATION', message);
  return parsed;
}

export function parseCandidateQuery(raw: Record<string, unknown>): MemoryCandidateQuery {
  const statusRaw = paramOrUndefined(raw.status) ?? 'all';
  if (statusRaw !== 'all' && !STATUSES.has(statusRaw as MemoryCandidateStatus)) {
    throw fail(400, 'MEMORY_INVALID_CANDIDATE_FILTER', '候选状态筛选无效');
  }
  const kind = paramOrUndefined(raw.kind);
  if (kind !== undefined && !KINDS.has(kind as MemoryCandidateKind)) {
    throw fail(400, 'MEMORY_INVALID_CANDIDATE_FILTER', '候选类型筛选无效');
  }
  const limit = integerParam(raw.limit, 50, 1, 200, 'limit 需为 1-200 的整数');
  const offset = integerParam(raw.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset 需为非负整数');
  const q = typeof raw.q === 'string' ? raw.q.trim().slice(0, 100) : '';
  return {
    status: statusRaw as MemoryCandidateQuery['status'],
    ...(kind ? { kind: kind as MemoryCandidateKind } : {}),
    ...(q ? { q } : {}),
    limit,
    offset,
  };
}

function pinnedOption(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw fail(400, 'MEMORY_INVALID_PROMOTE', '置顶标记必须是布尔值');
  return value;
}

function confidenceOption(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const confidence = Number(value);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw fail(400, 'MEMORY_INVALID_PROMOTE', '置信度需在 0 到 1 之间');
  }
  return confidence;
}

function expiresAtOption(value: unknown, now: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const expiresAt = Number(value);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) throw fail(400, 'MEMORY_INVALID_PROMOTE', '过期时间必须晚于当前时间');
  return expiresAt;
}

export function parsePromoteOptions(input: unknown, now: number): ParsedPromoteOptions {
  if (input === undefined || input === null) return { auto: false };
  const body = asObject(input, 'MEMORY_INVALID_PROMOTE', '晋升参数格式无效');
  const out: ParsedPromoteOptions = { auto: body.auto === true, pinned: pinnedOption(body.pinned) };
  const confidence = confidenceOption(body.confidence);
  if (confidence !== undefined) out.confidence = confidence;
  const expiresAt = expiresAtOption(body.expiresAt, now);
  if (expiresAt !== undefined) out.expiresAt = expiresAt;
  return out;
}

function applyBooleanPatch(body: Record<string, unknown>, merged: Record<string, unknown>, keys: string[]): void {
  for (const key of keys) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') throw fail(400, 'MEMORY_INVALID_POLICY', `${key} 必须是布尔值`);
    merged[key] = body[key];
  }
}

function applyUnitPatch(body: Record<string, unknown>, merged: Record<string, unknown>, keys: string[]): void {
  for (const key of keys) {
    if (body[key] === undefined) continue;
    const value = Number(body[key]);
    if (!Number.isFinite(value) || value < 0 || value > 1) throw fail(400, 'MEMORY_INVALID_POLICY', `${key} 需在 0 到 1 之间`);
    merged[key] = value;
  }
}

function applyIntPatch(body: Record<string, unknown>, merged: Record<string, unknown>, ranges: [string, number, number][]): void {
  for (const [key, min, max] of ranges) {
    const value = optionalNumberField(body, key, min, max, `${key} 需在 ${min} 到 ${max} 之间`, true);
    if (value !== undefined) merged[key] = value;
  }
}

export function parsePolicyPatch(current: MemoryGovernancePolicy, input: unknown): MemoryGovernancePolicy {
  const body = asObject(input, 'MEMORY_INVALID_POLICY', '记忆治理策略格式无效');
  const merged: Record<string, unknown> = { ...current };
  applyBooleanPatch(body, merged, ['autoExtract', 'autoPromote']);
  if (body.extractMode !== undefined) {
    if (typeof body.extractMode !== 'string' || !EXTRACT_MODES.has(body.extractMode as MemoryExtractionMode)) {
      throw fail(400, 'MEMORY_INVALID_POLICY', 'extractMode 只支持 rule、auto 或 llm');
    }
    merged.extractMode = body.extractMode;
  }
  applyUnitPatch(body, merged, ['promoteThreshold', 'dedupeThreshold', 'conflictThreshold', 'lowConfidence']);
  applyIntPatch(body, merged, [
    ['staleDays', 1, 3650],
    ['candidateTtlDays', 1, 365],
  ]);
  return normalizePolicy(merged);
}

function optionalNumberField(
  body: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  message: string,
  trunc = false,
): number | undefined {
  if (body[key] === undefined) return undefined;
  const value = Number(body[key]);
  if (!Number.isFinite(value) || value < min || value > max) throw fail(400, 'MEMORY_INVALID_POLICY', message);
  return trunc ? Math.trunc(value) : value;
}

function scanNumberField(body: Record<string, unknown>, key: 'staleDays' | 'lowConfidence'): number | undefined {
  if (body[key] === undefined) return undefined;
  const value = Number(body[key]);
  const min = key === 'staleDays' ? 1 : 0;
  const max = key === 'staleDays' ? 3650 : 1;
  const message = key === 'staleDays' ? 'staleDays 需在 1 到 3650 之间' : 'lowConfidence 需在 0 到 1 之间';
  if (!Number.isFinite(value) || value < min || value > max) throw fail(400, 'MEMORY_INVALID_FORGET_SCAN', message);
  return key === 'staleDays' ? Math.trunc(value) : value;
}

export function parseForgetScanOptions(input: unknown): ForgetScanOptions {
  if (input === undefined || input === null) return {};
  const body = asObject(input, 'MEMORY_INVALID_FORGET_SCAN', '遗忘扫描参数格式无效');
  const out: ForgetScanOptions = {};
  const staleDays = scanNumberField(body, 'staleDays');
  if (staleDays !== undefined) out.staleDays = staleDays;
  const lowConfidence = scanNumberField(body, 'lowConfidence');
  if (lowConfidence !== undefined) out.lowConfidence = lowConfidence;
  if (body.includeExpired !== undefined) {
    if (typeof body.includeExpired !== 'boolean') throw fail(400, 'MEMORY_INVALID_FORGET_SCAN', 'includeExpired 必须是布尔值');
    out.includeExpired = body.includeExpired;
  }
  return out;
}

export function parseForgetKeepOptions(input: unknown): ForgetKeepOptions {
  if (input === undefined || input === null) return {};
  const body = asObject(input, 'MEMORY_INVALID_FORGET_KEEP', '保留参数格式无效');
  if (body.snoozeDays === undefined) return {};
  const snoozeDays = Number(body.snoozeDays);
  if (!Number.isFinite(snoozeDays) || snoozeDays < 1 || snoozeDays > 3650) {
    throw fail(400, 'MEMORY_INVALID_FORGET_KEEP', 'snoozeDays 需在 1 到 3650 天之间');
  }
  return { snoozeDays: Math.trunc(snoozeDays) };
}
