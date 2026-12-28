/** Wave 5.9：记忆 LLM 抽取精炼与降级、离线质量评测基准、多跳冲突、Embedding 密钥入本机 Vault。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import type { PluginContext } from '../../kernel/plugin-api';
import { MemoryAdminService } from '../../core/memory/admin';
import { extractWithLlm, parseLlmMemoryItems, type MemoryLlmComplete } from '../../core/memory/llm-extract';
import { MEMORY_BENCHMARK_CASES, runLlmMemoryBenchmark, runRuleMemoryBenchmark } from '../../core/memory/eval-benchmark';
import { detectMultiHopConflicts, extractFactTriples } from '../../core/memory/multihop-conflicts';
import { detectSemanticConflicts } from '../../core/memory/semantic-conflicts';
import type { MemoryFact } from '../../core/memory/schema';
import type { EmbeddingVaultAccess } from '../../core/memory/embedding-types';
import { createMemoryRuntime } from '../../core/memory/runtime';
import { VaultUnavailableError } from '../cards/secret-vault';
import { registerMemoryRoutes } from '../routes/memory';
import type { RouteDeps } from '../routes/shared';

function memoryContext(dataDir: string): PluginContext {
  return {
    paths: { data: dataDir },
    register() {},
    inject(_key: string, apply: (value: unknown) => void) {
      apply(undefined);
    },
    on() {
      return () => undefined;
    },
    logger: { info() {}, warn() {}, error() {} },
  } as unknown as PluginContext;
}

function mountRoutes(admin: MemoryAdminService, cards?: unknown) {
  const handlers = new Map<string, (req: any, res: any) => unknown>();
  const app = {
    get: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`GET ${path}`, handler),
    post: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`POST ${path}`, handler),
    patch: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`PATCH ${path}`, handler),
    delete: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`DELETE ${path}`, handler),
    put: (path: string, handler: (req: any, res: any) => unknown) => void handlers.set(`PUT ${path}`, handler),
  } as unknown as Express;
  registerMemoryRoutes(app, { memory: admin, ...(cards ? { cards } : {}) } as unknown as RouteDeps);
  return async (key: string, req: Record<string, unknown>) => {
    const handler = handlers.get(key);
    assert.ok(handler, `路由未注册: ${key}`);
    const state: { status: number; body: any } = { status: 200, body: undefined };
    const res = {
      status(code: number) {
        state.status = code;
        return res;
      },
      json(body: unknown) {
        state.body = body;
        return res;
      },
      setHeader() {},
      send() {},
    };
    await handler({ params: {}, query: {}, body: {}, tenantId: 'default', ...req }, res);
    return state;
  };
}

function fakeFact(id: string, text: string): MemoryFact {
  return { id, text } as MemoryFact;
}

test('LLM 抽取解析：JSON fence、证据原句锚定、敏感/非法项跳过、类型回退、置信度收敛与去重', async () => {
  const source = '请记住：我喝咖啡不加糖，只喝美式。以后回复我用中文。';
  const raw = [
    '```json',
    JSON.stringify({
      items: [
        { text: '用户喝咖啡不加糖，只喝美式', kind: 'preference', quote: '我喝咖啡不加糖，只喝美式', confidence: 0.9 },
        { text: '用户喝咖啡不加糖，只喝美式', kind: 'preference', quote: '我喝咖啡不加糖', confidence: 0.8 },
        { text: '用户以后回复用中文', kind: 'not-a-kind', quote: '以后回复我用中文', confidence: 5 },
        { text: '用户 api_key=sk-live-secret-123456', kind: 'fact', quote: '我喝咖啡不加糖', confidence: 0.9 },
        { text: '模型编造的用户偏好', kind: 'preference', quote: '这句话不在原文里', confidence: 0.9 },
        { text: '短', kind: 'fact', quote: '我喝咖啡不加糖', confidence: 0.9 },
      ],
    }),
    '```',
  ].join('\n');
  const parsed = parseLlmMemoryItems(raw, source);
  assert.equal(parsed.invalidJson, false);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0]?.text, '用户喝咖啡不加糖，只喝美式');
  assert.equal(parsed.items[0]?.kind, 'preference');
  assert.equal(parsed.items[0]?.quote, '我喝咖啡不加糖，只喝美式');
  assert.equal(parsed.items[1]?.kind, 'fact');
  assert.equal(parsed.items[1]?.confidence, 0.98);
  assert.ok(parsed.skipped.some((item) => item.reason === 'sensitive'));
  assert.ok(parsed.skipped.some((item) => item.reason === 'llm_quote_not_found'));
  assert.ok(parsed.skipped.some((item) => item.reason === 'llm_invalid_text'));
  assert.equal(parsed.rejectedQuote, 1);

  const fencedArray = parseLlmMemoryItems(
    'prefix ```json\n[{"text":"用户偏好简洁提交信息","kind":"preference","quote":"简洁提交","confidence":0.7}]\n``` suffix',
    '用户偏好简洁提交，简洁提交信息',
  );
  assert.equal(fencedArray.items.length, 1);
  assert.equal(fencedArray.items[0]?.confidence, 0.7);

  const invalid = await extractWithLlm({ content: source, complete: async () => ({ content: '这不是 JSON' }) });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error, 'LLM 返回内容不是合法 JSON');

  const unanchored = await extractWithLlm({
    content: source,
    complete: async () => ({ content: JSON.stringify({ items: [{ text: '用户偏好茶饮', quote: '用户喜欢喝茶' }] }) }),
  });
  assert.equal(unanchored.ok, false);
  assert.equal(unanchored.error, 'LLM 证据引用未能在原文定位');

  const keepAlive = setInterval(() => undefined, 50);
  const timedOut = await extractWithLlm({
    content: source,
    timeoutMs: 20,
    complete: (_messages, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  }).finally(() => clearInterval(keepAlive));
  assert.equal(timedOut.ok, false);
  assert.ok(timedOut.error?.includes('超时'));

  const empty = await extractWithLlm({ content: source, complete: async () => ({ content: '{"items":[]}' }) });
  assert.equal(empty.ok, true);
  assert.equal(empty.items.length, 0);
});

test('治理抽取 LLM 接线：llm 模式持久化 extractor/证据/模型，失败与证据失锚降级规则并记录原因', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-llm-'));
  try {
    const now = () => 1_800_000_000_000;
    const runtime = createMemoryRuntime(memoryContext(root));
    const mock: MemoryLlmComplete = async (_messages, _options) => ({
      content: JSON.stringify({
        items: [
          { text: '用户喝咖啡不加糖，只喝美式', kind: 'preference', quote: '我喝咖啡不加糖，只喝美式', confidence: 0.91 },
          { text: '用户以后回复都用中文', kind: 'constraint', quote: '以后回复我都用中文', confidence: 0.88 },
        ],
      }),
      model: 'mock-local-llm',
    });
    const admin = new MemoryAdminService(runtime, now, mock);
    const governance = admin.governance;
    const result = await governance.extract('default' as string, {
      mode: 'llm',
      messages: [{ role: 'user', content: '请记住：我喝咖啡不加糖，只喝美式；以后回复我都用中文。' }],
    });
    assert.equal(result.extraction.mode, 'llm');
    assert.equal(result.extraction.llmCandidates, 2);
    assert.equal(result.extraction.ruleCandidates, 0);
    assert.equal(result.extraction.fallbackCandidates, 0);
    assert.equal(result.extraction.error, undefined);
    assert.equal(result.created.length, 2);
    const coffee = result.created.find((item) => item.text === '用户喝咖啡不加糖，只喝美式');
    assert.ok(coffee);
    assert.equal(coffee.extractor, 'llm');
    assert.equal(coffee.evidenceQuote, '我喝咖啡不加糖，只喝美式');
    assert.equal(coffee.extractorModel, 'mock-local-llm');
    assert.equal(coffee.kind, 'preference');
    const listed = governance.listCandidates('default', { status: 'pending' });
    assert.equal(listed.candidates.find((item) => item.id === coffee.id)?.extractor, 'llm');

    const noLlmAdmin = new MemoryAdminService(createMemoryRuntime(memoryContext(mkdtempSync(join(tmpdir(), 'mh-memory-llm-rule-')))), now);
    const autoRule = await noLlmAdmin.governance.extract('default', {
      mode: 'auto',
      messages: [{ role: 'user', content: '请记住：我以后都用中文回复' }],
    });
    assert.equal(autoRule.extraction.mode, 'auto');
    assert.equal(autoRule.extraction.ruleCandidates, 1);
    assert.equal(autoRule.created[0]?.extractor, 'rule');

    const failingMock: MemoryLlmComplete = async () => {
      throw new Error('mock gateway down');
    };
    const failAdmin = new MemoryAdminService(
      createMemoryRuntime(memoryContext(mkdtempSync(join(tmpdir(), 'mh-memory-llm-fail-')))),
      now,
      failingMock,
    );
    const fallback = await failAdmin.governance.extract('default', {
      mode: 'llm',
      messages: [{ role: 'user', content: '请记住：我以后都用中文回复' }],
    });
    assert.equal(fallback.extraction.fallbackCandidates, 1);
    assert.equal(fallback.extraction.llmCandidates, 0);
    assert.ok(fallback.extraction.error?.includes('mock gateway down'));
    assert.equal(fallback.created[0]?.extractor, 'rule-fallback');

    const emptyAdmin = new MemoryAdminService(
      createMemoryRuntime(memoryContext(mkdtempSync(join(tmpdir(), 'mh-memory-llm-empty-')))),
      now,
      async () => ({ content: '{"items":[]}' }),
    );
    const empty = await emptyAdmin.governance.extract('default', {
      mode: 'llm',
      messages: [{ role: 'user', content: '请记住：我以后都用中文回复' }],
    });
    assert.equal(empty.counts.created, 0);
    assert.equal(empty.extraction.fallbackCandidates, 0);
    assert.ok(empty.skipped.some((item) => item.reason === 'no-signal'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('策略 extractMode 与 HTTP benchmark：规则基线/LLM 评测/错误码与权限', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-bench-'));
  try {
    const runtime = createMemoryRuntime(memoryContext(root));
    const admin = new MemoryAdminService(runtime, () => 1_800_000_000_000);
    const call = mountRoutes(admin);
    assert.equal((await call('GET /api/memory/governance', {})).body.policy.extractMode, 'auto');
    const patched = await call('PATCH /api/memory/governance/policy', { body: { extractMode: 'llm' } });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.policy.extractMode, 'llm');
    assert.equal(
      (await call('PATCH /api/memory/governance/policy', { body: { extractMode: 'magic' } })).body.code,
      'MEMORY_INVALID_POLICY',
    );
    assert.equal(
      (await call('POST /api/memory/extract', { body: { mode: 'magic', messages: [{ role: 'user', content: '你好' }] } })).body.code,
      'MEMORY_EXTRACT_INVALID',
    );

    const ruleReport = await call('POST /api/memory/extract/benchmark', { body: { mode: 'rule' } });
    assert.equal(ruleReport.status, 200);
    assert.equal(ruleReport.body.mode, 'rule');
    assert.equal(ruleReport.body.cases, MEMORY_BENCHMARK_CASES.length);
    assert.ok(ruleReport.body.f1 >= 0.85);
    assert.ok(ruleReport.body.noiseRejection >= 0.9);
    assert.equal(ruleReport.body.quoteAnchoring, 1);

    const noLlm = await call('POST /api/memory/extract/benchmark', { body: { mode: 'llm' } });
    assert.equal(noLlm.status, 503);
    assert.equal(noLlm.body.code, 'MEMORY_LLM_UNAVAILABLE');
    const invalid = await call('POST /api/memory/extract/benchmark', { body: { mode: 'bad' } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, 'MEMORY_BENCHMARK_INVALID');
    const readonly = await call('POST /api/memory/extract/benchmark', { body: { mode: 'rule' }, apiRole: 'readonly' });
    assert.equal(readonly.status, 403);

    const mock: MemoryLlmComplete = async (messages) => {
      const user = messages[1]?.content ?? '';
      const entry = MEMORY_BENCHMARK_CASES.find((item) => user.includes(item.text));
      if (!entry) return { content: '{"items":[]}' };
      if (entry.noise) return { content: JSON.stringify({ items: [] }) };
      const items = entry.expects.map((expect) => ({
        text: `${expect.any[0]}（长期偏好）`,
        kind: 'preference',
        quote: entry.text,
        confidence: 0.9,
      }));
      return { content: `\`\`\`json\n${JSON.stringify({ items })}\n\`\`\`` };
    };
    const llmReport = await runLlmMemoryBenchmark(mock);
    assert.equal(llmReport.mode, 'llm');
    assert.equal(llmReport.fallbacks, 0);
    assert.equal(llmReport.f1, 1);
    assert.equal(llmReport.precision, 1);
    assert.equal(llmReport.recall, 1);
    assert.equal(llmReport.noiseRejection, 1);
    assert.equal(llmReport.quoteAnchoring, 1);
    assert.equal(llmReport.failedCases.length, 0);

    const down = await runLlmMemoryBenchmark(async () => {
      throw new Error('down');
    });
    assert.equal(down.mode, 'llm');
    assert.equal(down.fallbacks, MEMORY_BENCHMARK_CASES.length);
    assert.ok(down.failedCases.length > 0);

    const llmAdmin = new MemoryAdminService(
      createMemoryRuntime(memoryContext(mkdtempSync(join(tmpdir(), 'mh-memory-bench-llm-')))),
      () => 1_800_000_000_000,
      mock,
    );
    const llmCall = mountRoutes(llmAdmin);
    const viaRoute = await llmCall('POST /api/memory/extract/benchmark', { body: { mode: 'llm' } });
    assert.equal(viaRoute.status, 200);
    assert.equal(viaRoute.body.f1, 1);
    const ruleBaseline = runRuleMemoryBenchmark();
    assert.equal(ruleBaseline.mode, 'rule');
    assert.equal(ruleBaseline.fallbacks, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('多跳冲突：别名链属性矛盾、逆向上级关系、别名桥接不误报与 maxDepth 限制', () => {
  const triples = extractFactTriples('小羊也叫Kira\nKira的主题是深色', 'f1');
  assert.equal(triples.length, 2);
  assert.deepEqual(
    triples.map((item) => [item.subject, item.relation, item.object]),
    [
      ['小羊', 'alias', 'Kira'],
      ['Kira', 'theme', '深色'],
    ],
  );
  const facts = [fakeFact('f1', '小羊也叫Kira；Kira的主题是深色')];
  const hits = detectMultiHopConflicts('小羊的主题是浅色', facts);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.reason, 'multi_hop');
  assert.equal(hits[0]?.hops, 2);
  assert.ok(hits[0]?.score >= 0.8);
  assert.deepEqual(hits[0]?.path, ['小羊', '别名', 'Kira', '主题', '浅色', '≠', '深色']);

  const sameValue = detectMultiHopConflicts('Kira的主题是深色', facts);
  assert.equal(sameValue.length, 0);

  const chain = [fakeFact('f2', '甲也叫乙；乙又叫丙；丙的主题是深色')];
  const twoHop = detectMultiHopConflicts('甲的主题是浅色', chain, { maxDepth: 3 });
  assert.equal(twoHop.length, 1);
  assert.equal(twoHop[0]?.hops, 3);
  assert.deepEqual(twoHop[0]?.path, ['甲', '别名', '乙', '别名', '丙', '主题', '浅色', '≠', '深色']);
  assert.equal(detectMultiHopConflicts('甲的主题是浅色', chain, { maxDepth: 2 }).length, 0);
  assert.equal(detectMultiHopConflicts('丁的主题是浅色', chain).length, 0);

  const orgFacts = [fakeFact('f3', '张三的下级是小明')];
  const inverse = detectMultiHopConflicts('小明的上级是李四', orgFacts);
  assert.equal(inverse.length, 1);
  assert.equal(inverse[0]?.factId, 'f3');
  assert.equal(inverse[0]?.hops, 2);
  assert.deepEqual(inverse[0]?.path, ['小明', '上级', '李四', '≠', '张三']);
  assert.equal(detectMultiHopConflicts('小明的上级是张三', orgFacts).length, 0);
  const other = detectMultiHopConflicts('小明的下级是李四', orgFacts);
  assert.equal(other.length, 0);

  const reverseCandidate = [fakeFact('f4', '李四的上级是王五')];
  const managesHit = detectMultiHopConflicts('张三的下级是李四', reverseCandidate);
  assert.equal(managesHit.length, 1);
  assert.deepEqual(managesHit[0]?.path, ['张三', '下级', '李四', '≠', '王五']);

  const aliasBridge = [fakeFact('f5', '张三的下级是小明；张三也叫老张')];
  assert.equal(detectMultiHopConflicts('小明的上级是老张', aliasBridge).length, 0);

  const merged = detectSemanticConflicts('小羊的主题是浅色', undefined, facts, {}, 0.75, 1_800_000_000_000);
  assert.ok(merged.some((item) => item.factId === 'f1' && item.reason === 'multi_hop' && item.path?.length));
  assert.equal(
    detectSemanticConflicts('小羊的主题是浅色', undefined, [fakeFact('f6', '小羊的主题是浅色')], {}, 0.75, 1_800_000_000_000).length,
    0,
  );
});

interface FakeVault extends EmbeddingVaultAccess {
  entries: Map<string, string>;
}

function fakeVault(entries = new Map<string, string>()): FakeVault {
  return {
    entries,
    get: (tenantId, ref) => entries.get(`${tenantId}:${ref}`),
    has: (tenantId, ref) => entries.has(`${tenantId}:${ref}`),
    set: (tenantId, ref, value) => void entries.set(`${tenantId}:${ref}`, value),
    remove: (tenantId, ref) => entries.delete(`${tenantId}:${ref}`),
  };
}

function embeddingServer() {
  const requests: { url: string; auth?: string }[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({ url: req.url ?? '', auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ embedding: [4, 5, 6, 7] }] }));
    });
  });
  return {
    requests,
    async start() {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      return `http://127.0.0.1:${address.port}/v1`;
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test('Embedding 密钥入 Vault：明文不落盘、请求带保管库密钥、重载与缺失回退、草稿测试不持久化、清除', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-vault-'));
  const server = embeddingServer();
  try {
    const baseUrl = await server.start();
    const vault = fakeVault();
    const runtime = createMemoryRuntime(memoryContext(root));
    const admin = new MemoryAdminService(runtime, () => 1_800_000_000_000);
    const call = mountRoutes(admin, { getVault: () => vault });

    const saved = await call('PATCH /api/memory/embedding', {
      body: { enabled: true, baseUrl, model: 'vault-embed', apiKey: 'sk-vault-secret-1234' },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.apiKeyRef, 'memory.embedding.apiKey');
    assert.equal(saved.body.apiKeySource, 'vault');
    assert.equal(saved.body.status, 'ok');
    assert.ok(!JSON.stringify(saved.body).includes('sk-vault-secret-1234'));
    assert.equal(vault.entries.get('default:memory.embedding.apiKey'), 'sk-vault-secret-1234');
    const disk = readFileSync(join(root, 'memory.json'), 'utf8');
    assert.ok(!disk.includes('sk-vault-secret-1234'));
    assert.ok(disk.includes('memory.embedding.apiKey'));

    const vector = await runtime.embedText('default', 'vault auth check');
    assert.deepEqual(vector, [4, 5, 6, 7]);
    assert.equal(server.requests.at(-1)?.auth, 'Bearer sk-vault-secret-1234');

    const draftTest = await call('POST /api/memory/embedding/test', {
      body: { baseUrl, model: 'draft-embed', apiKey: 'sk-draft-once-5678' },
    });
    assert.equal(draftTest.status, 200);
    assert.equal(draftTest.body.ok, true);
    assert.equal(server.requests.at(-1)?.auth, 'Bearer sk-draft-once-5678');
    const afterDraft = JSON.parse(readFileSync(join(root, 'memory.json'), 'utf8')) as { embeddingConfig: Record<string, unknown> };
    assert.equal(afterDraft.embeddingConfig.model, 'vault-embed');
    assert.ok(!JSON.stringify(afterDraft).includes('sk-draft-once-5678'));

    const storedTest = await call('POST /api/memory/embedding/test', { body: {} });
    assert.equal(storedTest.body.ok, true);
    assert.equal(server.requests.at(-1)?.auth, 'Bearer sk-vault-secret-1234');

    const reloaded = createMemoryRuntime(memoryContext(root));
    const reloadedAdmin = new MemoryAdminService(reloaded, () => 1_800_000_000_000);
    const reloadedVault = fakeVault(new Map(vault.entries));
    const reloadedCall = mountRoutes(reloadedAdmin, { getVault: () => reloadedVault });
    assert.equal((await reloadedCall('GET /api/memory/embedding', {})).body.apiKeySource, 'vault');
    await reloaded.embedText('default', 'after reload');
    assert.equal(server.requests.at(-1)?.auth, 'Bearer sk-vault-secret-1234');

    const missing = createMemoryRuntime(memoryContext(root));
    const missingAdmin = new MemoryAdminService(missing, () => 1_800_000_000_000);
    const missingCall = mountRoutes(missingAdmin, { getVault: () => fakeVault() });
    const missingView = (await missingCall('GET /api/memory/embedding', {})).body;
    assert.equal(missingView.apiKeyRef, 'memory.embedding.apiKey');
    assert.equal(missingView.apiKeySource, 'none');
    assert.equal(missingView.status, 'unconfigured');
    const beforeMissing = server.requests.length;
    assert.equal(await missing.embedText('default', 'missing vault key'), undefined);
    assert.equal(server.requests.length, beforeMissing);
    const missingFailure = missing.embeddingView('default', Date.now());
    assert.ok(missingFailure.usage.failures >= 1);
    assert.ok(missingFailure.usage.lastError?.includes('未找到密钥引用'));
    const missingTest = await missingCall('POST /api/memory/embedding/test', { body: {} });
    assert.equal(missingTest.body.ok, false);
    assert.ok(String(missingTest.body.error).includes('未找到密钥引用'));

    const notFound = await call('PATCH /api/memory/embedding', { body: { apiKeyRef: 'memory.other.key' } });
    assert.equal(notFound.status, 400);
    assert.equal(notFound.body.code, 'MEMORY_EMBEDDING_SECRET_NOT_FOUND');
    const badConflict = await call('PATCH /api/memory/embedding', { body: { apiKey: 'sk-both', clearApiKey: true } });
    assert.equal(badConflict.status, 400);
    assert.equal(badConflict.body.code, 'MEMORY_EMBEDDING_INVALID');
    const badRef = await call('PATCH /api/memory/embedding', { body: { apiKeyRef: 'bad ref!' } });
    assert.equal(badRef.status, 400);

    const cleared = await call('PATCH /api/memory/embedding', { body: { clearApiKey: true } });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.apiKeyRef, '');
    assert.equal(cleared.body.apiKeySource, 'none');
    assert.equal(vault.entries.has('default:memory.embedding.apiKey'), false);
    const afterClear = JSON.parse(readFileSync(join(root, 'memory.json'), 'utf8')) as { embeddingConfig: Record<string, unknown> };
    assert.equal(afterClear.embeddingConfig.apiKeyRef, '');
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Embedding Vault 适配器：保管库未就绪时保存密钥返回 503 MEMORY_SECRET_VAULT_UNAVAILABLE', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-memory-vault503-'));
  try {
    const runtime = createMemoryRuntime(memoryContext(root));
    const admin = new MemoryAdminService(runtime, () => 1_800_000_000_000);
    const broken = {
      get: () => '',
      has: () => false,
      set: () => {
        throw new VaultUnavailableError();
      },
      remove: () => false,
    };
    const call = mountRoutes(admin, { getVault: () => broken });
    const saved = await call('PATCH /api/memory/embedding', {
      body: { enabled: false, baseUrl: 'http://127.0.0.1:11434/v1', model: 'm', apiKey: 'sk-secret-503' },
    });
    assert.equal(saved.status, 503);
    assert.equal(saved.body.code, 'MEMORY_SECRET_VAULT_UNAVAILABLE');
    let disk = '';
    try {
      disk = readFileSync(join(root, 'memory.json'), 'utf8');
    } catch {
      disk = '';
    }
    assert.ok(!disk.includes('sk-secret-503'));
    assert.ok(!disk.includes('memory.embedding.apiKey'));
    const direct = admin.governance.updateEmbedding('default', { enabled: false, baseUrl: 'http://127.0.0.1:11434/v1', model: 'm' });
    assert.equal(direct.apiKeyRef, '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
