// server/cards/card-tokens.ts —— 卡片响应凭据（防盲猜卡片 id；凭据只发给看见卡片列表/SSE 的页面）。
import type { Request } from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';

export const CARD_TOKEN_HEADER = 'x-maharness-card-token';

export function cardTokenRequired(): boolean {
  const mode = (process.env.MAHARNESS_MODE ?? 'local').trim().toLowerCase();
  if (mode === 'trusted' || mode === 'remote') return true;
  return process.env.MAHARNESS_CARD_TOKEN?.trim() !== '0';
}

export function providedCardToken(req: Request): string {
  const fromBody = (req.body as { cardToken?: unknown } | undefined)?.cardToken;
  if (typeof fromBody === 'string' && fromBody.trim()) return fromBody.trim();
  const header = req.headers[CARD_TOKEN_HEADER];
  const one = Array.isArray(header) ? header[0] : header;
  return typeof one === 'string' ? one.trim() : '';
}

interface IssuedCardToken {
  token: string;
  sessionId?: string;
  createdAt: number;
  expiresAt: number;
}

/**
 * 与审批的一次性墓碑不同：卡片响应在业务层由首答胜出 + 幂等键保证只落定一次，
 * 因此凭据在卡片过期前保持有效，网络丢响应时用同幂等键重试仍能拿到原结果。
 */
export class CardTokenRegistry {
  private map = new Map<string, IssuedCardToken>();

  issue(cardId: string, sessionId: string | undefined, expiresAt: number): string {
    const now = Date.now();
    const current = this.map.get(cardId);
    if (current && current.expiresAt > now) return current.token;
    const token = randomBytes(16).toString('hex');
    this.map.set(cardId, { token, sessionId, createdAt: now, expiresAt });
    return token;
  }

  verify(cardId: string, provided: string): 'ok' | 'invalid' | 'expired' {
    const record = this.map.get(cardId);
    if (!record) return 'invalid';
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(record.token, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return 'invalid';
    if (record.expiresAt <= Date.now()) return 'expired';
    return 'ok';
  }

  prune(liveIds: Set<string>): void {
    const now = Date.now();
    for (const [id, record] of this.map) {
      if (!liveIds.has(id) && record.expiresAt <= now) this.map.delete(id);
    }
  }

  size(): number {
    return this.map.size;
  }
}

export const cardTokens = new CardTokenRegistry();
