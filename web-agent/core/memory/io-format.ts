import { createHash } from 'node:crypto';
import { inspectMemoryText } from './privacy';
import {
  BLOCK_CONTENT_MAX,
  BLOCK_NAME_MAX,
  FACT_TEXT_MAX,
  MAX_BLOCKS_PER_TENANT,
  MAX_FACTS_PER_TENANT,
  MemoryRuntimeError,
  type MemoryRuntime,
} from './runtime';
import type { MemorySource } from './schema';
import type { MemoryExportBlock, MemoryExportBundle, MemoryExportFact, MemoryExportPayload, ParsedMemoryBundle } from './io-types';

export const MEMORY_BUNDLE_FORMAT = 'maharness.memory.bundle';
export const MEMORY_BUNDLE_VERSION = 1;
const MEMORY_IMPORT_MAX_FACTS = MAX_FACTS_PER_TENANT;
const MEMORY_IMPORT_MAX_BLOCKS = MAX_BLOCKS_PER_TENANT;

const SOURCES: MemorySource[] = ['user', 'agent', 'tool', 'import', 'system'];

function fail(status: number, code: string, message: string): MemoryRuntimeError {
  return new MemoryRuntimeError(status, code, message);
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalValue(record[key])]),
    );
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function normalizeMemoryText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function exportFact(fact: MemoryRuntime['facts'][number], tenantId: string, knownIds: Set<string>): MemoryExportFact {
  return {
    id: fact.id,
    text: fact.text,
    ts: fact.ts,
    source: fact.source,
    confidence: fact.confidence,
    ...(fact.expiresAt !== undefined ? { expiresAt: fact.expiresAt } : {}),
    ...(fact.revokedAt !== undefined ? { revokedAt: fact.revokedAt } : {}),
    conflictsWith: fact.conflictsWith.filter((id) => id !== fact.id && knownIds.has(id) && fact.tenantId === tenantId),
    pinned: fact.pinned,
  };
}

function exportBlocks(runtime: MemoryRuntime, tenantId: string): MemoryExportBlock[] {
  const prefix = `${tenantId}\0`;
  return Object.entries(runtime.blocks)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, block]) => ({ name: key.slice(prefix.length), content: block.content, ts: block.ts }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function exportMemoryBundle(runtime: MemoryRuntime, tenantId: string, now: number): MemoryExportBundle {
  const tenantFacts = runtime.facts.filter((fact) => fact.tenantId === tenantId);
  const knownIds = new Set(tenantFacts.map((fact) => fact.id));
  const payload: MemoryExportPayload = {
    format: MEMORY_BUNDLE_FORMAT,
    version: MEMORY_BUNDLE_VERSION,
    exportedAt: now,
    facts: tenantFacts.map((fact) => exportFact(fact, tenantId, knownIds)).sort((a, b) => a.id.localeCompare(b.id)),
    blocks: exportBlocks(runtime, tenantId),
  };
  const digest = sha256Hex(canonicalJson(payload));
  return { ...payload, integrity: { algorithm: 'sha256', digest } };
}

function markdownFact(fact: MemoryExportFact): string {
  const bits = [`source=${fact.source}`, `confidence=${fact.confidence}`];
  if (fact.pinned) bits.push('pinned');
  if (fact.expiresAt !== undefined) bits.push(`expiresAt=${new Date(fact.expiresAt).toISOString()}`);
  if (fact.revokedAt !== undefined) bits.push(`revokedAt=${new Date(fact.revokedAt).toISOString()}`);
  if (fact.conflictsWith.length) bits.push(`conflicts=${fact.conflictsWith.join(',')}`);
  return `- [${fact.id}] ${fact.text}\n  - ${bits.join(' · ')}`;
}

export function renderMemoryMarkdown(bundle: MemoryExportBundle): string {
  const lines = [
    '# Maharness Memory Export',
    '',
    `- format: ${bundle.format}`,
    `- version: ${bundle.version}`,
    `- exportedAt: ${new Date(bundle.exportedAt).toISOString()}`,
    `- facts: ${bundle.facts.length}`,
    `- blocks: ${bundle.blocks.length}`,
    '',
    '## 核心记忆块',
    '',
  ];
  if (!bundle.blocks.length) lines.push('_无_');
  for (const block of bundle.blocks) lines.push(`### ${block.name}`, '', block.content, '');
  lines.push('## 长期记忆', '');
  if (!bundle.facts.length) lines.push('_无_');
  for (const fact of bundle.facts) lines.push(markdownFact(fact));
  return `${lines.join('\n').trimEnd()}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonInput(input: unknown): unknown {
  if (typeof input !== 'string') return input;
  try {
    return JSON.parse(input) as unknown;
  } catch {
    throw fail(400, 'MEMORY_IMPORT_INVALID', '导入文件不是有效 JSON');
  }
}

function verifyNativeIntegrity(raw: Record<string, unknown>): void {
  const integrity = raw.integrity;
  if (!isRecord(integrity) || integrity.algorithm !== 'sha256' || typeof integrity.digest !== 'string') {
    throw fail(400, 'MEMORY_IMPORT_INVALID', '导入包缺少有效的完整性校验信息');
  }
  const payload = {
    format: raw.format,
    version: raw.version,
    exportedAt: raw.exportedAt,
    facts: raw.facts,
    blocks: raw.blocks ?? [],
  };
  if (sha256Hex(canonicalJson(payload)) !== integrity.digest) {
    throw fail(400, 'MEMORY_IMPORT_CHECKSUM_MISMATCH', '导入包完整性校验失败：文件内容可能被修改或损坏');
  }
}

function parseConflicts(value: unknown, index: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) {
    throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包第 ${index + 1} 条记忆的冲突引用无效`);
  }
  const ids: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 64) {
      throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包第 ${index + 1} 条记忆的冲突引用无效`);
    }
    const id = raw.trim();
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function finiteTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseNativeFactText(value: Record<string, unknown>, index: number): string {
  const text = typeof value.text === 'string' ? value.text.trim() : '';
  if (!text || text.length > FACT_TEXT_MAX) {
    throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包第 ${index + 1} 条记忆内容为空或超过 ${FACT_TEXT_MAX} 字`);
  }
  if (inspectMemoryText(text).sensitive) {
    throw fail(422, 'MEMORY_SENSITIVE', `导入包第 ${index + 1} 条记忆疑似包含凭据、私钥或敏感凭据路径，已拒绝导入`);
  }
  return text;
}

function parseNativeFact(value: unknown, index: number, now: number): MemoryExportFact {
  if (!isRecord(value)) throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包第 ${index + 1} 条记忆格式无效`);
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  if (!id || id.length > 64) throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包第 ${index + 1} 条记忆缺少有效 id`);
  const text = parseNativeFactText(value, index);
  const source =
    typeof value.source === 'string' && SOURCES.includes(value.source as MemorySource) ? (value.source as MemorySource) : 'import';
  const confidence = Number(value.confidence);
  const ts = Number(value.ts);
  const expiresAt = finiteTimestamp(value.expiresAt);
  const revokedAt = finiteTimestamp(value.revokedAt);
  return {
    id,
    text,
    ts: Number.isFinite(ts) && ts > 0 ? ts : now,
    source,
    confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.8,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(revokedAt !== undefined ? { revokedAt } : {}),
    conflictsWith: parseConflicts(value.conflictsWith, index),
    pinned: value.pinned === true,
  };
}

function parseNativeBlock(value: unknown, index: number, now: number): MemoryExportBlock {
  if (!isRecord(value)) throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包第 ${index + 1} 个核心记忆块格式无效`);
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const content = typeof value.content === 'string' ? value.content.trim() : '';
  if (!name || name.length > BLOCK_NAME_MAX) throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包第 ${index + 1} 个记忆块名称无效`);
  if (!content || content.length > BLOCK_CONTENT_MAX) {
    throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包第 ${index + 1} 个记忆块内容无效`);
  }
  if (inspectMemoryText(content).sensitive) {
    throw fail(422, 'MEMORY_SENSITIVE', `导入包第 ${index + 1} 个核心记忆块疑似包含敏感凭据，已拒绝导入`);
  }
  const ts = Number(value.ts);
  return { name, content, ts: Number.isFinite(ts) && ts > 0 ? ts : now };
}

function parseNativeBundle(raw: Record<string, unknown>, now: number): ParsedMemoryBundle {
  if (raw.version !== MEMORY_BUNDLE_VERSION) {
    throw fail(
      400,
      'MEMORY_IMPORT_UNSUPPORTED_VERSION',
      `不支持的记忆导入包版本：${String(raw.version)}（当前支持 v${MEMORY_BUNDLE_VERSION}）`,
    );
  }
  verifyNativeIntegrity(raw);
  if (!Array.isArray(raw.facts)) throw fail(400, 'MEMORY_IMPORT_INVALID', '导入包缺少 facts 列表');
  const rawBlocks = raw.blocks ?? [];
  if (!Array.isArray(rawBlocks)) throw fail(400, 'MEMORY_IMPORT_INVALID', '导入包 blocks 字段必须是数组');
  if (raw.facts.length > MEMORY_IMPORT_MAX_FACTS) {
    throw fail(400, 'MEMORY_IMPORT_TOO_LARGE', `导入包最多包含 ${MEMORY_IMPORT_MAX_FACTS} 条记忆`);
  }
  if (rawBlocks.length > MEMORY_IMPORT_MAX_BLOCKS) {
    throw fail(400, 'MEMORY_IMPORT_TOO_LARGE', `导入包最多包含 ${MEMORY_IMPORT_MAX_BLOCKS} 个核心记忆块`);
  }
  const facts: MemoryExportFact[] = [];
  const seenFacts = new Set<string>();
  raw.facts.forEach((value, index) => {
    const fact = parseNativeFact(value, index, now);
    if (seenFacts.has(fact.id)) throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包存在重复的记忆 id：${fact.id}`);
    seenFacts.add(fact.id);
    facts.push(fact);
  });
  const blocks: MemoryExportBlock[] = [];
  const seenBlocks = new Set<string>();
  rawBlocks.forEach((value, index) => {
    const block = parseNativeBlock(value, index, now);
    if (seenBlocks.has(block.name)) throw fail(400, 'MEMORY_IMPORT_INVALID', `导入包存在重复的核心记忆块名称：${block.name}`);
    seenBlocks.add(block.name);
    blocks.push(block);
  });
  const exportedAt = finiteTimestamp(raw.exportedAt);
  return {
    format: 'maharness',
    version: MEMORY_BUNDLE_VERSION,
    exportedAt: exportedAt !== undefined && exportedAt > 0 ? exportedAt : now,
    facts,
    blocks,
    warnings: [],
  };
}

function timestampOf(value: unknown, now: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 0 && value < 1e12 ? value * 1000 : value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return now;
}

function externalRows(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (!isRecord(raw)) throw fail(400, 'MEMORY_IMPORT_INVALID', '无法识别的记忆导入格式');
  for (const key of ['memories', 'results', 'data']) {
    if (Array.isArray(raw[key])) return raw[key] as unknown[];
  }
  throw fail(400, 'MEMORY_IMPORT_INVALID', '无法识别的记忆导入格式：需要 Maharness 导出包或 Mem0 兼容的记忆数组');
}

function externalTextOf(row: unknown): { text: string; record: Record<string, unknown> } | undefined {
  if (typeof row === 'string') {
    const text = row.trim();
    return text ? { text, record: {} } : undefined;
  }
  if (!isRecord(row)) return undefined;
  const raw = row.memory ?? row.content ?? row.text ?? row.fact;
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  return { text: raw.trim(), record: row };
}

function parseExternalBundle(raw: unknown, now: number): ParsedMemoryBundle {
  const rows = externalRows(raw);
  if (rows.length > MEMORY_IMPORT_MAX_FACTS) {
    throw fail(400, 'MEMORY_IMPORT_TOO_LARGE', `导入文件最多包含 ${MEMORY_IMPORT_MAX_FACTS} 条记忆`);
  }
  const facts: MemoryExportFact[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  rows.forEach((row, index) => {
    const entry = externalTextOf(row);
    if (!entry) {
      ignored += 1;
      return;
    }
    const { text, record } = entry;
    if (text.length > FACT_TEXT_MAX) {
      throw fail(400, 'MEMORY_IMPORT_INVALID', `第 ${index + 1} 条外部记忆超过 ${FACT_TEXT_MAX} 字`);
    }
    if (inspectMemoryText(text).sensitive) {
      throw fail(422, 'MEMORY_SENSITIVE', `第 ${index + 1} 条外部记忆疑似包含敏感凭据，已拒绝导入`);
    }
    const id = `import-${sha256Hex(normalizeMemoryText(text)).slice(0, 24)}`;
    if (seen.has(id)) {
      ignored += 1;
      return;
    }
    seen.add(id);
    const confidence = Number(record.confidence);
    facts.push({
      id,
      text,
      ts: timestampOf(record.createdAt ?? record.created_at ?? record.ts ?? record.timestamp, now),
      source: 'import',
      confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.8,
      conflictsWith: [],
      pinned: false,
    });
  });
  if (!facts.length) throw fail(400, 'MEMORY_IMPORT_EMPTY', '导入文件中没有可用的记忆内容');
  return {
    format: 'mem0',
    version: 0,
    exportedAt: now,
    facts,
    blocks: [],
    warnings: ignored ? [`已忽略 ${ignored} 条空白、重复或格式不兼容的外部记忆`] : [],
  };
}

export function parseMemoryImport(input: unknown, now: number): ParsedMemoryBundle {
  const raw = parseJsonInput(input);
  if (isRecord(raw) && typeof raw.format === 'string') {
    if (raw.format === MEMORY_BUNDLE_FORMAT) return parseNativeBundle(raw, now);
    if (!/^mem0\b/i.test(raw.format) && !/^mem0[._-]/i.test(raw.format)) {
      throw fail(400, 'MEMORY_IMPORT_UNSUPPORTED_FORMAT', `不支持的记忆导出格式：${raw.format}`);
    }
  }
  return parseExternalBundle(raw, now);
}
