/** server/store/sqlite/api-tokens.ts —— API Token 签发、校验与吊销仓储（ADR 0007） */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';

export class SqliteApiTokenRepo {
  constructor(private readonly db: Database.Database) {}

  createApiToken(input: { tenantId: string; role: 'admin' | 'member' | 'readonly'; label?: string; expiresAt?: number }): {
    id: string;
    token: string;
    tenantId: string;
    role: string;
    label?: string;
    createdAt: number;
    expiresAt?: number;
  } {
    const id = randomUUID();
    const token = `mh_${randomBytes(32).toString('base64url')}`;
    const createdAt = Date.now();
    this.db
      .prepare(`INSERT INTO api_tokens (id, tenant_id, role, token_hash, label, created_at, expires_at)
      VALUES (?,?,?,?,?,?,?)`)
      .run(id, input.tenantId, input.role, this.hashApiToken(token), input.label ?? null, createdAt, input.expiresAt ?? null);
    return {
      id,
      token,
      tenantId: input.tenantId,
      role: input.role,
      ...(input.label ? { label: input.label } : {}),
      createdAt,
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    };
  }

  findApiToken(token: string):
    | {
        id: string;
        tenantId: string;
        role: 'admin' | 'member' | 'readonly';
        createdAt: number;
        expiresAt?: number;
      }
    | undefined {
    if (!token) return undefined;
    const row = this.db
      .prepare(`SELECT id, tenant_id AS tenantId, role, created_at AS createdAt, expires_at AS expiresAt
      FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL`)
      .get(this.hashApiToken(token)) as
      | {
          id: string;
          tenantId: string;
          role: 'admin' | 'member' | 'readonly';
          createdAt: number;
          expiresAt?: number;
        }
      | undefined;
    if (!row) return undefined;
    if (row.expiresAt && row.expiresAt <= Date.now()) return undefined;
    try {
      this.db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(Date.now(), row.id);
    } catch {
      /* 统计失败不影响鉴权 */
    }
    return row;
  }

  listApiTokens(tenantId?: string): {
    id: string;
    tenantId: string;
    role: string;
    label?: string;
    createdAt: number;
    expiresAt?: number;
    revokedAt?: number;
    lastUsedAt?: number;
  }[] {
    const rows = tenantId
      ? this.db
          .prepare(`SELECT id, tenant_id AS tenantId, role, label, created_at AS createdAt,
          expires_at AS expiresAt, revoked_at AS revokedAt, last_used_at AS lastUsedAt
          FROM api_tokens WHERE tenant_id = ? ORDER BY created_at DESC`)
          .all(tenantId)
      : this.db
          .prepare(`SELECT id, tenant_id AS tenantId, role, label, created_at AS createdAt,
          expires_at AS expiresAt, revoked_at AS revokedAt, last_used_at AS lastUsedAt
          FROM api_tokens ORDER BY created_at DESC`)
          .all();
    return rows as {
      id: string;
      tenantId: string;
      role: string;
      label?: string;
      createdAt: number;
      expiresAt?: number;
      revokedAt?: number;
      lastUsedAt?: number;
    }[];
  }

  revokeApiToken(id: string): boolean {
    const result = this.db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(Date.now(), id);
    return result.changes > 0;
  }

  private hashApiToken(token: string): string {
    return createHash('sha256').update(String(token)).digest('hex');
  }
}
