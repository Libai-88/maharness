import test from 'node:test';
import assert from 'node:assert/strict';
import { CardBoard, normalizeQuestionOptions, normalizeSecretRef } from '../cards';
import { createCardTools } from '../card-tools';
import type { ToolContext } from '../../../kernel/plugin-api';

const owner = { tenantId: 'default', sessionId: 's1', runId: 'r1' };

test('Question 卡片：首答胜出、同幂等键重放原结果、不同决定被拒绝', async () => {
  const board = new CardBoard();
  const pending = board.askQuestion({
    question: '选择构建方式',
    options: [{ label: '本地', description: '不联网' }, { label: '远程' }],
    owner,
  });
  const card = board.listPending()[0];
  assert.equal(card.kind, 'question');
  assert.equal(card.payload.options.length, 2);
  const optionId = card.kind === 'question' ? card.payload.options[0].id : '';
  const invalid = board.respondQuestion(card.id, { answer: { optionId: 'missing' }, tenantId: 'default' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.ok === false && invalid.code, 'CARD_INVALID_ANSWER');
  const first = board.respondQuestion(card.id, { answer: { optionId }, idempotencyKey: 'k1', tenantId: 'default' });
  assert.equal(first.ok, true);
  const outcome = await pending;
  assert.equal(outcome.status, 'answered');
  assert.equal(outcome.result?.label, '本地');
  const replay = board.respondQuestion(card.id, { answer: { optionId }, idempotencyKey: 'k1', tenantId: 'default' });
  assert.equal(replay.ok, true);
  assert.equal(replay.ok && replay.duplicate, true);
  const second = board.respondQuestion(card.id, { answer: { text: '另一个' }, idempotencyKey: 'k2', tenantId: 'default' });
  assert.equal(second.ok, false);
  assert.equal(second.ok === false && second.code, 'CARD_ALREADY_ANSWERED');
});

test('Question 卡片：自由文本关闭时拒绝文本；至少两个不同选项', () => {
  const board = new CardBoard();
  const bad = normalizeQuestionOptions(['唯一']);
  assert.ok('error' in bad);
  assert.ok('error' in normalizeQuestionOptions([{ label: 'A' }, { label: 'a' }]));
  const good = normalizeQuestionOptions([{ label: 'A' }, { label: 'B' }]);
  assert.ok('options' in good);
  const pending = board.askQuestion({
    question: '只能选',
    options: ['A', 'B'],
    allowFreeText: false,
    owner,
  });
  const card = board.listPending()[0];
  const res = board.respondQuestion(card.id, { answer: { text: '自定义' }, tenantId: 'default' });
  assert.equal(res.ok === false && res.code, 'CARD_INVALID_ANSWER');
  board.cancel(card.id, { tenantId: 'default' });
  return pending.then((outcome) => assert.equal(outcome.status, 'cancelled'));
});

test('Secret 卡片：只记录引用与掩码，超时/租户隔离生效', async () => {
  assert.equal(normalizeSecretRef('../evil'), undefined);
  assert.equal(normalizeSecretRef('github.token'), 'github.token');
  const board = new CardBoard();
  const pending = board.askSecret({ title: 'GitHub 令牌', description: '只存本机', secretRef: 'github.token', owner });
  const card = board.listPending()[0];
  assert.equal(card.kind, 'secret');
  const wrongTenant = board.submitSecret(card.id, { secretRef: 'github.token', masked: '••••abcd' }, { tenantId: 'other' });
  assert.equal(wrongTenant.ok === false && wrongTenant.code, 'CARD_TENANT_MISMATCH');
  const wrongRef = board.submitSecret(card.id, { secretRef: 'other.ref', masked: '••••' }, { tenantId: 'default' });
  assert.equal(wrongRef.ok === false && wrongRef.code, 'CARD_INVALID_ANSWER');
  const ok = board.submitSecret(card.id, { secretRef: 'github.token', masked: '••••abcd' }, { tenantId: 'default', idempotencyKey: 's1' });
  assert.equal(ok.ok, true);
  const outcome = await pending;
  assert.deepEqual(outcome.result, { secretRef: 'github.token', masked: '••••abcd' });
  assert.equal(board.listPending().length, 0);

  const expiring = board.askSecret({ title: '临时', secretRef: 'tmp.key', owner });
  board.expireAll();
  assert.equal((await expiring).status, 'expired');
  const expired = board.respondQuestion(board.listPending()[0]?.id ?? 'none', { answer: { text: 'x' } });
  assert.equal(expired.ok, false);
});

test('卡片取消与信号中止都会落定并释放等待方', async () => {
  const board = new CardBoard();
  const pending = board.askQuestion({ question: '继续？', options: ['是', '否'], owner });
  const card = board.listPending()[0];
  const cancelled = board.cancel(card.id, { tenantId: 'default', reason: '用户关闭' });
  assert.equal(cancelled.ok, true);
  const outcome = await pending;
  assert.equal(outcome.status, 'cancelled');
  assert.equal(outcome.error, '用户关闭');

  const ac = new AbortController();
  const aborted = board.askQuestion({ question: '中止测试', options: ['A', 'B'], owner }, undefined, ac.signal);
  ac.abort();
  const result = await aborted;
  assert.equal(result.status, 'cancelled');
  assert.equal(board.listPending().length, 0);
});

test('ask_user / request_secret 工具：发 card_required 事件并等待已认证 UI 回答', async () => {
  const board = new CardBoard();
  const [askUser, requestSecret] = createCardTools(board);
  const events: unknown[] = [];
  const ctx = {
    tenantId: 'default',
    sessionId: 's1',
    runId: 'r1',
    turn: 1,
    sandboxRoot: '/tmp',
    emitEvent: (event: unknown) => events.push(event),
  } as unknown as ToolContext;

  const pendingUser = askUser.handler({ question: '选哪个？', options: ['甲', '乙'], allowFreeText: true, timeoutMinutes: 1 }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(events.length, 1);
  const ev = events[0] as { type: string; cardId: string; kind: string; payload: unknown };
  assert.equal(ev.type, 'card_required');
  assert.equal(ev.kind, 'question');
  const card = board.getPending(ev.cardId);
  assert.ok(card && card.kind === 'question');
  board.respondQuestion(ev.cardId, { answer: { text: '乙方案更好' }, tenantId: 'default' });
  const userResult = await pendingUser;
  assert.equal(userResult.ok, true);
  assert.equal((userResult.data as { answer: { text: string } }).answer.text, '乙方案更好');

  events.length = 0;
  const pendingSecret = requestSecret.handler({ title: 'GitHub 令牌', secretRef: 'github.token', description: '仅存本机' }, ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const secretEvent = events[0] as { type: string; cardId: string; payload: Record<string, unknown> };
  assert.equal(secretEvent.type, 'card_required');
  assert.deepEqual(secretEvent.payload, { secretRef: 'github.token' });
  board.submitSecret(secretEvent.cardId, { secretRef: 'github.token', masked: '••••wxyz' }, { tenantId: 'default' });
  const secretResult = await pendingSecret;
  assert.equal(secretResult.ok, true);
  assert.deepEqual(secretResult.data, { cardId: secretEvent.cardId, status: 'submitted', secretRef: 'github.token', masked: '••••wxyz' });
});

test('request_secret 拒绝非法 secretRef 且不创建卡片', async () => {
  const board = new CardBoard();
  const [, requestSecret] = createCardTools(board);
  const ctx = { tenantId: 'default', turn: 1, sandboxRoot: '/tmp' } as unknown as ToolContext;
  const result = await requestSecret.handler({ title: '坏引用', secretRef: '../escape' }, ctx);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /secretRef/);
  assert.equal(board.listPending().length, 0);
});
