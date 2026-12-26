import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventBus } from '../../kernel/bus';
import { createSecretBox } from '../../kernel/secret-box';
import { Store } from '../db';
import { CardBoard } from '../../core/chat/cards';
import { CardsService } from '../cards/cards-service';
import { registerCardRoutes } from '../routes/cards';
import { cardTokens } from '../cards/card-tokens';

type Handler = (req: Record<string, unknown>, res: Record<string, unknown>) => unknown;

function createHarness(withKey = true) {
  const dir = mkdtempSync(join(tmpdir(), 'mh-cards-'));
  const store = new Store(join(dir, 'agent.db'));
  const bus = new EventBus();
  const secrets = createSecretBox();
  if (withKey) secrets.configure(randomBytes(32));
  const board = new CardBoard();
  board.onRegister = (card) => bus.emit({ type: 'chat.card.register', data: card, ts: Date.now() });
  board.onResolve = (event) => bus.emit({ type: 'chat.card.resolve', data: event, ts: Date.now() });
  const chat = {
    providers: [],
    getRuntimePrompt: () => '',
    listApprovals: () => [],
    listCards: (filter?: { tenantId?: string; sessionId?: string; codingSessionId?: string }) => board.listPending(filter),
    getPendingCard: (id: string) => board.getPending(id),
    createSecretCard: (input: Parameters<CardBoard['createSecretRequest']>[0]) => board.createSecretRequest(input),
    respondQuestionCard: (
      id: string,
      answer: { optionId?: string; text?: string },
      opts?: { idempotencyKey?: string; tenantId?: string },
    ) => board.respondQuestion(id, { answer, ...opts }),
    submitSecretCard: (id: string, result: { secretRef: string; masked: string }, opts?: { idempotencyKey?: string; tenantId?: string }) =>
      board.submitSecret(id, result, opts),
    cancelCard: (id: string, opts?: { tenantId?: string; reason?: string; idempotencyKey?: string }) => board.cancel(id, opts),
  };
  const kernel = {
    paths: { data: dir },
    bus,
    secrets,
    config: { get: <T>(_key: string, fallback?: T): T => fallback as T },
    plugins: {
      resolveService: (key: string) => (key === 'service:chat' ? chat : undefined),
      capabilities: () => [],
    },
  };
  const cards = new CardsService(kernel as never, store);
  const handlers = new Map<string, Handler>();
  const app = {
    get: (path: string, handler: Handler) => (handlers.set(`GET ${path}`, handler), app),
    post: (path: string, handler: Handler) => (handlers.set(`POST ${path}`, handler), app),
  };
  registerCardRoutes(app as never, { kernel, store, cards } as never);
  const invoke = async (
    key: string,
    opts: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    let status = 200;
    let result: unknown;
    const res = {
      status(code: number) {
        status = code;
        return res;
      },
      json(value: unknown) {
        result = value;
        return res;
      },
    };
    await handlers.get(key)!({ params: opts.params ?? {}, query: opts.query ?? {}, body: opts.body, headers: opts.headers ?? {} }, res);
    return { status, result: result as Record<string, unknown> };
  };
  const cleanup = () => {
    cards.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, store, bus, board, secrets, cards, invoke, cleanup };
}

const owner = { tenantId: 'default', sessionId: 's1', runId: 'r1' };

describe('通用卡片 API / 服务', () => {
  test('question：需要卡片 token；首答胜出；幂等重放返回原结果；不同决定 409', async () => {
    const h = createHarness();
    try {
      const pending = h.board.askQuestion({
        title: '选择方案',
        question: '用哪个方案？',
        options: [{ label: '方案 A' }, { label: '方案 B', description: '更快' }],
        owner,
      });
      const listed = await h.invoke('GET /api/cards', { query: { sessionId: 's1' } });
      assert.equal(listed.status, 200);
      const cards = listed.result.cards as { id: string; cardToken?: string; kind: string; payload: { options: { id: string }[] } }[];
      assert.equal(cards.length, 1);
      assert.equal(cards[0].kind, 'question');
      assert.ok(cards[0].cardToken);
      const cardId = cards[0].id;
      const optionId = cards[0].payload.options[0].id;

      const noToken = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: cardId },
        body: { answer: { optionId }, idempotencyKey: 'k1' },
      });
      assert.equal(noToken.status, 401);
      const badToken = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: cardId },
        headers: { 'x-maharness-card-token': 'deadbeef' },
        body: { answer: { optionId }, idempotencyKey: 'k1' },
      });
      assert.equal(badToken.status, 403);

      const ok = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: cardId },
        headers: { 'x-maharness-card-token': cards[0].cardToken! },
        body: { answer: { optionId }, idempotencyKey: 'k1' },
      });
      assert.equal(ok.status, 200);
      assert.equal((ok.result.card as { status: string }).status, 'answered');
      const outcome = await pending;
      assert.equal(outcome.result?.label, '方案 A');

      const replay = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: cardId },
        headers: { 'x-maharness-card-token': cards[0].cardToken! },
        body: { answer: { text: '改答案' }, idempotencyKey: 'k1' },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.result.duplicate, true);
      assert.equal((replay.result.card as { result?: { label?: string } }).result?.label, '方案 A');

      const conflict = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: cardId },
        headers: { 'x-maharness-card-token': cards[0].cardToken! },
        body: { answer: { text: '改答案' }, idempotencyKey: 'k2' },
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.result.code, 'CARD_ALREADY_ANSWERED');
      assert.equal(h.board.listPending().length, 0);
    } finally {
      h.cleanup();
    }
  });

  test('secret：值只进加密保管库；响应/列表/DB 无明文；同幂等键重放同结果', async () => {
    const h = createHarness();
    const plain = 'ghp_superSecretToken_1234567890';
    try {
      const created = await h.invoke('POST /api/cards/secret-request', {
        body: { title: 'GitHub 令牌', description: '只保存在本机', secretRef: 'github.token', codingSessionId: 'cs_fake0000' },
      });
      assert.equal(created.status, 200);
      const card = created.result.card as { id: string; cardToken: string; kind: string; payload: { secretRef: string } };
      assert.equal(card.kind, 'secret');
      assert.deepEqual(card.payload, { secretRef: 'github.token' });
      const listed = await h.invoke('GET /api/cards', { query: { codingSessionId: 'cs_fake0000' } });
      const listedCard = (listed.result.cards as { id: string; cardToken: string }[])[0];
      assert.equal(listedCard.id, card.id);
      const body = {
        value: plain,
        cardToken: listedCard.cardToken,
        idempotencyKey: 'secret-1',
      };
      const saved = await h.invoke('POST /api/cards/:id/respond', { params: { id: card.id }, body });
      assert.equal(saved.status, 200);
      const savedCard = saved.result.card as { status: string; result?: { secretRef?: string; masked?: string } };
      assert.equal(savedCard.status, 'submitted');
      assert.equal(savedCard.result?.secretRef, 'github.token');
      assert.equal(savedCard.result?.masked, '••••7890');
      assert.equal(h.cards.getVault().get('default', 'github.token'), plain);
      assert.equal(h.cards.getVault().list('default')[0].masked, '••••7890');

      const vaultFile = readFileSync(join(h.dir, 'secrets-vault.json'), 'utf8');
      assert.equal(vaultFile.includes(plain), false);
      assert.ok(vaultFile.includes('v2:'));
      const dbRow = JSON.stringify(h.store.cards.get(card.id));
      assert.equal(dbRow.includes(plain), false);
      const listAll = await h.invoke('GET /api/cards', { query: { status: 'all' } });
      assert.equal(JSON.stringify(listAll.result).includes(plain), false);

      const replay = await h.invoke('POST /api/cards/:id/respond', { params: { id: card.id }, body });
      assert.equal(replay.status, 200);
      assert.equal(replay.result.duplicate, true);
      assert.equal((replay.result.card as { result?: { masked?: string } }).result?.masked, '••••7890');
      const conflict = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: card.id },
        body: { ...body, idempotencyKey: 'secret-2' },
      });
      assert.equal(conflict.status, 409);
      assert.equal(JSON.stringify(conflict.result).includes(plain), false);
    } finally {
      h.cleanup();
    }
  });

  test('secret：主密钥未就绪时 fail-closed 返回 503，不落明文文件', async () => {
    const h = createHarness(false);
    try {
      const created = await h.invoke('POST /api/cards/secret-request', {
        body: { title: 'GitHub 令牌', secretRef: 'github.token' },
      });
      const card = created.result.card as { id: string; cardToken: string };
      const res = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: card.id },
        body: { value: 'plain-secret-value', cardToken: card.cardToken, idempotencyKey: 'k1' },
      });
      assert.equal(res.status, 503);
      assert.equal(res.result.code, 'SECRET_VAULT_UNAVAILABLE');
      assert.equal(existsSync(join(h.dir, 'secrets-vault.json')), false);
      assert.equal(h.board.getPending(card.id)?.kind, 'secret');
    } finally {
      h.cleanup();
    }
  });

  test('approval：审批卡复用卡片 token/幂等语义，决策驱动等待方并回写终态', async () => {
    const h = createHarness();
    try {
      const { cardId, decision } = h.cards.createApprovalCard({
        tenantId: 'default',
        title: '推送到 origin/main',
        body: '绑定 headSha 与 digest',
        payload: { action: 'push', headSha: 'abc', digest: 'def' },
        codingSessionId: 'cs_test0001',
      });
      const listed = await h.invoke('GET /api/cards', { query: { codingSessionId: 'cs_test0001' } });
      const card = (listed.result.cards as { id: string; cardToken: string; kind: string }[])[0];
      assert.equal(card.id, cardId);
      assert.equal(card.kind, 'approval');
      assert.ok(card.cardToken);
      const denied = await h.invoke('POST /api/cards/:id/respond', { params: { id: cardId }, body: { approved: true } });
      assert.equal(denied.status, 401);
      const approved = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: cardId },
        body: { approved: true, cardToken: card.cardToken, idempotencyKey: 'a1' },
      });
      assert.equal(approved.status, 200);
      assert.equal((approved.result.card as { status: string }).status, 'approved');
      assert.equal((await decision).approved, true);
      const finalized = h.cards.finalizeApprovalCard(cardId, 'executed', { pushed: true });
      assert.equal(finalized?.status, 'executed');
      const replay = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: cardId },
        body: { approved: false, cardToken: card.cardToken, idempotencyKey: 'a1' },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.result.duplicate, true);
      assert.equal((replay.result.card as { status: string }).status, 'executed');

      const { cardId: rejectedId, decision: rejected } = h.cards.createApprovalCard({
        tenantId: 'default',
        title: '拒绝测试',
        payload: { action: 'delete_branch' },
        codingSessionId: 'cs_test0001',
      });
      const token = h.cards.issueToken(rejectedId)!;
      const reject = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: rejectedId },
        body: { approved: false, cardToken: token, idempotencyKey: 'r1' },
      });
      assert.equal(reject.status, 200);
      assert.equal((reject.result.card as { status: string }).status, 'rejected');
      assert.equal((await rejected).approved, false);
    } finally {
      h.cleanup();
    }
  });

  test('过期卡片进入工作台提醒（pending/expired/unanswered 统计）', async () => {
    const h = createHarness();
    try {
      const pending = h.board.askQuestion({ question: '会过期的问题', options: ['A', 'B'], owner });
      h.board.expireAll();
      const outcome = await pending;
      assert.equal(outcome.status, 'expired');
      const summary = h.cards.cardSummary('default');
      assert.equal(summary.pending, 0);
      assert.equal(summary.expired, 1);
      assert.equal(summary.unanswered, 1);
      assert.equal(summary.items[0].title, '会过期的问题');
      assert.equal(summary.items[0].status, 'expired');
      // 过期卡片不能再被回答
      const listed = await h.invoke('GET /api/cards', { query: { status: 'all' } });
      const card = (listed.result.cards as { id: string }[])[0];
      const token = cardTokens.issue(card.id, 's1', Date.now() + 60_000);
      const res = await h.invoke('POST /api/cards/:id/respond', {
        params: { id: card.id },
        body: { answer: { optionId: 'opt_1' }, cardToken: token, idempotencyKey: 'late' },
      });
      assert.equal(res.status, 410);
    } finally {
      h.cleanup();
    }
  });
});
