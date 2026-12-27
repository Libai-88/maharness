// server/routes/card-history.ts —— 卡片历史中心与过期/终态清理（对标 Linear Inbox / OpenHands confirmations 历史筛选）。
import type { Express, Request } from 'express';
import type { Store } from '../db';
import type { CardsRepository, CardRow, CardStatus } from '../store/cards-repo';
import { auditSecurityAction } from '../http/audit-actions';
import { tenantIdOf, type RouteDeps } from './shared';

const VALID_STATUSES = new Set<CardStatus>([
  'pending',
  'answered',
  'submitted',
  'approved',
  'rejected',
  'executed',
  'expired',
  'cancelled',
  'failed',
]);
const TERMINAL_STATUSES: CardStatus[] = ['answered', 'submitted', 'approved', 'rejected', 'executed', 'expired', 'cancelled', 'failed'];

function repoOf(deps: RouteDeps): CardsRepository {
  return (deps.store as unknown as Store).cards;
}

function parseStatuses(raw: unknown): CardStatus[] | undefined {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim() === 'all') return undefined;
  const out = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is CardStatus => VALID_STATUSES.has(s as CardStatus));
  return out.length ? out : undefined;
}

function requireWrite(req: Request, res: import('express').Response): boolean {
  if ((req as Request & { apiRole?: string }).apiRole === 'readonly') {
    res.status(403).json({ error: '只读令牌无权清理卡片历史', code: 'USER_AUTHORIZATION_REQUIRED' });
    return false;
  }
  return true;
}

function strParam(req: Request, key: string): string {
  const v = req.query[key];
  return typeof v === 'string' ? v.trim() : '';
}

export function registerCardHistoryRoutes(app: Express, deps: RouteDeps): void {
  registerHistoryListRoute(app, deps);
  registerHistoryMutationRoutes(app, deps);
}

function resolveStatuses(statusParam: string): CardStatus[] | undefined {
  if (statusParam === 'pending') return ['pending'];
  if (statusParam === 'resolved') return TERMINAL_STATUSES;
  return parseStatuses(statusParam);
}

function resolveKind(raw: string): CardRow['kind'] | undefined {
  if (raw === 'question' || raw === 'secret' || raw === 'approval') return raw;
  return undefined;
}

function registerHistoryListRoute(app: Express, deps: RouteDeps): void {
  app.get('/api/cards/history', (req, res) => {
    const tenantId = tenantIdOf(req);
    const repo = repoOf(deps);
    repo.expireStale();
    const kind = resolveKind(strParam(req, 'kind'));
    const statuses = resolveStatuses(strParam(req, 'status'));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const before = Number(req.query.before) || undefined;
    const q = strParam(req, 'q').slice(0, 200);
    const sessionId = strParam(req, 'sessionId');
    const codingSessionId = strParam(req, 'codingSessionId');
    const filter = {
      tenantId,
      ...(kind ? { kind } : {}),
      ...(statuses ? { statuses } : {}),
      ...(before && before > 0 ? { before } : {}),
      ...(q ? { q } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(codingSessionId ? { codingSessionId } : {}),
    };
    const rows = repo.list({ ...filter, limit });
    const last = rows[rows.length - 1];
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      cards: rows,
      total: repo.count(filter),
      nextBefore: rows.length === limit && last ? last.createdAt : null,
      statusCounts: repo.statusCounts(tenantId),
    });
  });
}

function registerHistoryMutationRoutes(app: Express, deps: RouteDeps): void {
  app.post('/api/cards/history/expire', (req, res) => {
    if (!requireWrite(req, res)) return;
    const expired = repoOf(deps).expireStale();
    if (expired > 0) {
      auditSecurityAction(deps.store, { capability: 'card.history.expire', object: 'cards', reason: `expired=${expired}` });
    }
    res.json({ ok: true, expired });
  });

  app.post('/api/cards/history/prune', (req, res) => {
    if (!requireWrite(req, res)) return;
    const rawDays = (req.body as { olderThanDays?: unknown } | undefined)?.olderThanDays;
    const olderThanDays = rawDays === undefined ? 30 : Math.max(0, Math.min(3650, Math.floor(Number(rawDays) || 0)));
    const { pruned, cutoff } = repoOf(deps).pruneTerminal(tenantIdOf(req), olderThanDays);
    auditSecurityAction(deps.store, {
      capability: 'card.history.prune',
      object: 'cards',
      reason: `pruned=${pruned};olderThanDays=${olderThanDays}`,
    });
    res.json({ ok: true, pruned, cutoff });
  });
}
