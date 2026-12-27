// server/routes/cards.ts —— 通用交互卡片 API（question / secret / approval）。
// 口径：列表返回 pending 卡的 token；回答必须回带 token（default 强制）+ 幂等键；密钥值只进内存并立即写入加密保管库。
import type { Express, Request } from 'express';
import { tenantIdOf, type RouteDeps } from './shared';
import { auditAuthorizationDenial, auditAuthorizationGrant, decideCredentialAuthorization } from '../security-policy';
import { CARD_TOKEN_HEADER, cardTokenRequired, cardTokens, providedCardToken } from '../cards/card-tokens';
import type { CardActionBody } from '../cards/cards-types';
import type { CardRow, CardStatus } from '../store/cards-repo';
import { registerCardHistoryRoutes } from './card-history';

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
const VALID_KINDS = new Set(['question', 'secret', 'approval']);

let warnedLoose = false;

function requireWrite(req: Request): boolean {
  return (req as Request & { apiRole?: string }).apiRole !== 'readonly';
}

function parseStatuses(raw: unknown): CardStatus[] | undefined {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim() === 'all') return undefined;
  const list = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item): item is CardStatus => VALID_STATUSES.has(item as CardStatus));
  return list.length ? list : ['pending'];
}

function requireCardToken(req: Request, res: import('express').Response, deps: RouteDeps, cardId: string, object: string): boolean {
  const provided = providedCardToken(req);
  const verdict = provided ? cardTokens.verify(cardId, provided) : undefined;
  const decision = decideCredentialAuthorization({
    enabled: cardTokenRequired(),
    supplied: Boolean(provided),
    valid: verdict === 'ok',
  });
  if (!decision.allowed) {
    const reason = decision.reason === 'invalid' ? 'card-token-invalid' : 'card-token-required';
    auditAuthorizationDenial(deps.kernel, { subject: 'anonymous', capability: 'card:respond', object, reason }, deps.store);
    if (decision.reason === 'invalid') {
      res.status(403).json({ error: '卡片凭据无效（请重新获取卡片列表后重试）', code: 'CARD_TOKEN_INVALID' });
    } else {
      res.status(401).json({
        error: `未授权：响应卡片需要凭据（先 GET /api/cards 取 cardToken，回带于 ${CARD_TOKEN_HEADER} 头或 body.cardToken）`,
        code: 'CARD_TOKEN_REQUIRED',
      });
    }
    return false;
  }
  if (provided && verdict === 'ok') {
    auditAuthorizationGrant(deps.kernel, { subject: 'card-token', capability: 'card:respond', object }, deps.store);
  }
  if (!cardTokenRequired() && !warnedLoose) {
    warnedLoose = true;
    console.warn('[cards] MAHARNESS_CARD_TOKEN=0：本地兼容模式未强制卡片凭据；远程或受信部署仍会强制。');
  }
  return true;
}

function registerListRoute(app: Express, deps: RouteDeps): void {
  app.get('/api/cards', (req, res) => {
    const cards = deps.cards;
    if (!cards) return res.json({ cards: [] });
    const tenantId = tenantIdOf(req);
    const sessionId = typeof req.query.sessionId === 'string' && req.query.sessionId.trim() ? req.query.sessionId.trim() : undefined;
    const codingSessionId =
      typeof req.query.codingSessionId === 'string' && req.query.codingSessionId.trim() ? req.query.codingSessionId.trim() : undefined;
    const kindRaw = typeof req.query.kind === 'string' ? req.query.kind.trim() : '';
    const kind = VALID_KINDS.has(kindRaw) ? (kindRaw as CardRow['kind']) : undefined;
    const statusParam = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const statuses = statusParam === 'all' ? undefined : (parseStatuses(req.query.status) ?? ['pending']);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 100));
    res.json({
      cards: cards.list(tenantId, {
        ...(sessionId ? { sessionId } : {}),
        ...(codingSessionId ? { codingSessionId } : {}),
        ...(kind ? { kind } : {}),
        statuses,
        limit,
      }),
    });
  });
}

function registerSecretRequestRoute(app: Express, deps: RouteDeps): void {
  app.post('/api/cards/secret-request', (req, res) => {
    if (!requireWrite(req)) return res.status(403).json({ error: 'AI 请求密钥需要用户写权限', code: 'USER_AUTHORIZATION_REQUIRED' });
    const cards = deps.cards;
    if (!cards) return res.status(503).json({ error: '卡片服务尚未就绪' });
    const tenantId = tenantIdOf(req);
    const body = (req.body ?? {}) as {
      title?: unknown;
      description?: unknown;
      secretRef?: unknown;
      sessionId?: unknown;
      codingSessionId?: unknown;
    };
    const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined;
    if (sessionId && !deps.store.getSession(sessionId, tenantId)) return res.status(404).json({ error: '会话不存在' });
    const result = cards.createSecretRequest(tenantId, {
      title: typeof body.title === 'string' ? body.title : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      secretRef: typeof body.secretRef === 'string' ? body.secretRef : undefined,
      ...(sessionId ? { sessionId } : {}),
      ...(typeof body.codingSessionId === 'string' && body.codingSessionId.trim() ? { codingSessionId: body.codingSessionId.trim() } : {}),
    });
    return res.status(result.status).json(result.body);
  });
}

function registerRespondRoute(app: Express, deps: RouteDeps): void {
  app.post('/api/cards/:id/respond', (req, res) => {
    if (!requireWrite(req)) return res.status(403).json({ error: '响应卡片需要用户写权限', code: 'USER_AUTHORIZATION_REQUIRED' });
    const cards = deps.cards;
    if (!cards) return res.status(503).json({ error: '卡片服务尚未就绪' });
    const id = req.params.id;
    if (!requireCardToken(req, res, deps, id, '/api/cards/:id/respond')) return;
    const body = (req.body ?? {}) as CardActionBody & { cardToken?: unknown };
    const { cardToken: _omit, ...action } = body;
    const result = cards.respond(tenantIdOf(req), id, action);
    return res.status(result.status).json(result.body);
  });
}

export function registerCardRoutes(app: Express, deps: RouteDeps): void {
  registerCardHistoryRoutes(app, deps);
  registerListRoute(app, deps);
  registerSecretRequestRoute(app, deps);
  registerRespondRoute(app, deps);
}
