// server/routes/security-audit-tools.ts —— 审计保留策略配置/预览/清理与 Vault 密钥使用追溯（挂载于 requireAdmin 保护的 /api/security/* 前缀下）。
import type { Express, Request } from 'express';
import type { Store } from '../db';
import { auditSecurityAction } from '../http/audit-actions';
import {
  configureAuditRetention,
  getAuditRetentionPolicy,
  sanitizeAuditRetention,
  type AuditRetentionPolicy,
} from '../store/audit-retention';
import type { AuthorizationAuditRow } from '../store/audit-types';
import type { SecretUseContext } from '../cards/secret-vault';
import type { RouteDeps } from './shared';

function requireAdminWrite(req: Request, res: import('express').Response): boolean {
  if ((req as Request & { apiRole?: string }).apiRole === 'readonly') {
    res.status(403).json({ error: '只读令牌无权修改审计保留策略', code: 'USER_AUTHORIZATION_REQUIRED' });
    return false;
  }
  return true;
}

function formatUseContext(ctx?: SecretUseContext): string {
  const parts: Record<string, string> = {};
  if (ctx?.cardId) parts.cardId = ctx.cardId;
  if (ctx?.codingSessionId) parts.codingSessionId = ctx.codingSessionId;
  if (ctx?.sessionId) parts.sessionId = ctx.sessionId;
  return Object.keys(parts).length ? JSON.stringify(parts) : 'direct';
}

export function bindVaultUseAudit(deps: RouteDeps): void {
  const vault = deps.cards?.getVault();
  if (!vault) return;
  vault.setUseAuditHook((_tenantId, ref, context) => {
    auditSecurityAction(deps.store, {
      capability: 'secret.use',
      object: `vault:${ref}`,
      subject: context?.subject ?? 'vault-internal',
      reason: formatUseContext(context),
    });
  });
}

function loadRetentionPolicy(deps: RouteDeps): AuditRetentionPolicy {
  return configureAuditRetention({
    retentionDays: deps.kernel?.config?.get<number>('audit.retentionDays', 90) ?? 90,
    maxRows: deps.kernel?.config?.get<number>('audit.maxRows', 10000) ?? 10000,
  });
}

function registerRetentionRoutes(app: Express, deps: RouteDeps): void {
  loadRetentionPolicy(deps);

  app.get('/api/security/audit/retention', (_req, res) => {
    const policy = getAuditRetentionPolicy();
    const store = deps.store as unknown as Store;
    const resInfo = store.runAuthorizationAuditRetention(policy, false);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ policy, preview: resInfo.preview ?? null });
  });

  app.post('/api/security/audit/retention/preview', (req, res) => {
    const policy = sanitizeAuditRetention((req.body ?? {}) as Partial<AuditRetentionPolicy>);
    const store = deps.store as unknown as Store;
    const resInfo = store.runAuthorizationAuditRetention(policy, false);
    res.json({ policy, preview: resInfo.preview ?? null });
  });

  app.put('/api/security/audit/retention', (req, res) => {
    if (!requireAdminWrite(req, res)) return;
    const policy = sanitizeAuditRetention((req.body ?? {}) as Partial<AuditRetentionPolicy>);
    deps.kernel?.config?.setPersistent('audit.retentionDays', policy.retentionDays);
    deps.kernel?.config?.setPersistent('audit.maxRows', policy.maxRows);
    const applied = configureAuditRetention(policy);
    auditSecurityAction(deps.store, {
      capability: 'audit.retention.update',
      object: 'authorization_audit',
      reason: `days=${applied.retentionDays};maxRows=${applied.maxRows}`,
    });
    res.json({ ok: true, policy: applied });
  });

  app.post('/api/security/audit/retention/prune', (req, res) => {
    if (!requireAdminWrite(req, res)) return;
    const policy = sanitizeAuditRetention(
      (req.body as { policy?: Partial<AuditRetentionPolicy> } | undefined)?.policy ?? getAuditRetentionPolicy(),
    );
    const store = deps.store as unknown as Store;
    const result = store.runAuthorizationAuditRetention(policy, true);
    auditSecurityAction(deps.store, {
      capability: 'audit.retention.prune',
      object: 'authorization_audit',
      reason: `deleted=${result.deleted};remaining=${result.remaining}`,
    });
    res.json({ ok: true, ...result, policy: sanitizeAuditRetention(policy) });
  });
}

function matchesFilter(row: AuthorizationAuditRow, secretRef?: string, cardId?: string, codingSessionId?: string): boolean {
  if (secretRef && row.object !== `vault:${secretRef}`) return false;
  const ctx = row.reason && row.reason.startsWith('{') ? (JSON.parse(row.reason) as Record<string, string>) : {};
  if (cardId && ctx.cardId !== cardId) return false;
  if (codingSessionId && ctx.codingSessionId !== codingSessionId) return false;
  return true;
}

function safeMatch(row: AuthorizationAuditRow, secretRef?: string, cardId?: string, codingSessionId?: string): boolean {
  try {
    return matchesFilter(row, secretRef, cardId, codingSessionId);
  } catch {
    return false;
  }
}

function registerSecretUsageRoute(app: Express, deps: RouteDeps): void {
  app.get('/api/security/secrets/usage', (req, res) => {
    const str = (k: string) => (typeof req.query[k] === 'string' ? String(req.query[k]).trim() : '');
    const secretRef = str('secretRef');
    const cardId = str('cardId');
    const codingSessionId = str('codingSessionId');
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const q = cardId || codingSessionId || secretRef || undefined;
    const page = deps.store.queryAuthorizationAudit({ capability: 'secret.use', ...(q ? { q } : {}), limit: 500 });
    const events = page.events
      .filter((row) => safeMatch(row, secretRef || undefined, cardId || undefined, codingSessionId || undefined))
      .slice(0, limit);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      events,
      total: events.length,
      filter: { secretRef: secretRef || null, cardId: cardId || null, codingSessionId: codingSessionId || null },
    });
  });
}

export function registerSecurityAuditToolRoutes(app: Express, deps: RouteDeps): void {
  bindVaultUseAudit(deps);
  registerRetentionRoutes(app, deps);
  registerSecretUsageRoute(app, deps);
}
