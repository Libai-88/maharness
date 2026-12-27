// server/http/audit-export.ts —— 授权审计的 HTTP 查询解析与 RFC 4180 CSV 导出。
import type { AuthorizationAuditOutcome, AuthorizationAuditQuery, AuthorizationAuditRow } from '../store/audit-types';

const OUTCOMES = new Set<AuthorizationAuditOutcome>(['granted', 'denied', 'connected', 'disconnected']);

export interface AuditHttpQuery extends AuthorizationAuditQuery {
  format: 'json' | 'csv';
}

export type AuditHttpQueryResult = { ok: true; value: AuditHttpQuery } | { ok: false; error: string };

function text(raw: unknown, max: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  return value.slice(0, max);
}

function epoch(raw: unknown): number | undefined | null {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'string' && !/^-?\d+(\.\d+)?$/.test(raw.trim())) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function optionalNumber(raw: unknown): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function parseTimes(raw: Record<string, unknown>): { from?: number; to?: number } | { error: string } {
  const from = epoch(raw.from);
  const to = epoch(raw.to);
  if (from === null || to === null) return { error: '无效的时间过滤参数' };
  if (from !== undefined && to !== undefined && from > to) return { error: '开始时间不能晚于结束时间' };
  return { from, to };
}

function parsedQuery(raw: Record<string, unknown>, format: 'json' | 'csv', outcomeRaw?: string): AuditHttpQuery {
  const times = parseTimes(raw);
  const safeTimes = 'error' in times ? {} : times;
  const q = text(raw.q, 200);
  const subject = text(raw.subject, 80);
  const capability = text(raw.capability, 80);
  const limit = optionalNumber(raw.limit);
  const offset = optionalNumber(raw.offset);
  return {
    format,
    ...(q ? { q } : {}),
    ...(outcomeRaw ? { outcome: outcomeRaw as AuthorizationAuditOutcome } : {}),
    ...(subject ? { subject } : {}),
    ...(capability ? { capability } : {}),
    ...(safeTimes.from !== undefined ? { from: safeTimes.from } : {}),
    ...(safeTimes.to !== undefined ? { to: safeTimes.to } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(offset !== undefined ? { offset } : {}),
  };
}

export function parseAuditHttpQuery(raw: Record<string, unknown>): AuditHttpQueryResult {
  const outcomeRaw = text(raw.outcome, 20);
  if (outcomeRaw && !OUTCOMES.has(outcomeRaw as AuthorizationAuditOutcome)) {
    return { ok: false, error: `无效的 outcome 过滤值：${outcomeRaw}` };
  }
  const times = parseTimes(raw);
  if ('error' in times) return { ok: false, error: times.error };
  const formatRaw = text(raw.format, 10);
  if (formatRaw && formatRaw !== 'json' && formatRaw !== 'csv') {
    return { ok: false, error: 'format 仅支持 json 或 csv' };
  }
  return { ok: true, value: parsedQuery(raw, formatRaw === 'csv' ? 'csv' : 'json', outcomeRaw) };
}

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let cell = typeof value === 'string' ? value : String(value);
  // 防 Excel 公式注入：文本单元格以 = + - @ 或制表符/回车开头时前置单引号。
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(cell)) cell = `'${cell}`;
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

export function auditToCsv(rows: AuthorizationAuditRow[]): string {
  const header = ['id', 'occurred_at_ms', 'occurred_at_iso', 'outcome', 'subject', 'capability', 'object', 'reason'];
  const lines = rows.map((row) =>
    [row.id, row.occurredAt, new Date(row.occurredAt).toISOString(), row.outcome, row.subject, row.capability, row.object, row.reason]
      .map(csvCell)
      .join(','),
  );
  return `\uFEFF${[header.join(','), ...lines].join('\r\n')}\r\n`;
}

export function auditExportFilename(now = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return `maharness-audit-${stamp}.csv`;
}
