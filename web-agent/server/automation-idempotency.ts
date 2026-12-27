import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { AutomationError } from './automation-errors';

export interface IdempotencyRecord {
  tenantId: string;
  key: string;
  fingerprint: string;
  statusCode: number;
  responseJson: string;
  createdAt: number;
}

const MAX_KEY_LENGTH = 128;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function hasWhitespaceOrControl(value: string): boolean {
  if (/\s/.test(value)) return true;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function normalizeIdempotencyKey(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new AutomationError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key 必须是字符串');
  }
  const key = value.trim();
  if (!key) return undefined;
  if (key.length > MAX_KEY_LENGTH || hasWhitespaceOrControl(key)) {
    throw new AutomationError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key 需为 1-128 个不含空白或控制字符的字符');
  }
  return key;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, canonical(record[key])]),
    );
  }
  return value;
}

export function requestFingerprint(scope: string, payload: unknown): string {
  const material = JSON.stringify(canonical({ scope, payload }));
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

export class AutomationIdempotencyRepository {
  constructor(private readonly db: Database.Database) {}

  get(tenantId: string, key: string): IdempotencyRecord | undefined {
    const row = this.db.prepare('SELECT * FROM automation_idempotency_v1 WHERE tenant_id=? AND key=?').get(tenantId, key) as
      | Record<string, unknown>
      | undefined;
    if (!row) return undefined;
    return {
      tenantId: String(row.tenant_id),
      key: String(row.key),
      fingerprint: String(row.fingerprint),
      statusCode: Number(row.status_code),
      responseJson: String(row.response_json),
      createdAt: Number(row.created_at),
    };
  }

  save(input: IdempotencyRecord): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO automation_idempotency_v1 (tenant_id,key,fingerprint,status_code,response_json,created_at)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(tenant_id,key) DO UPDATE SET fingerprint=excluded.fingerprint, status_code=excluded.status_code,
           response_json=excluded.response_json, created_at=excluded.created_at`,
        )
        .run(input.tenantId, input.key, input.fingerprint, input.statusCode, input.responseJson, input.createdAt);
      this.db
        .prepare('DELETE FROM automation_idempotency_v1 WHERE tenant_id=? AND created_at < ?')
        .run(input.tenantId, input.createdAt - RETENTION_MS);
    })();
  }
}
