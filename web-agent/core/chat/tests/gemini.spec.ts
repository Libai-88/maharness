import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ChatCachePlan, LLMChunk, LLMMessage, ToolDef } from '../../../kernel/plugin-api';
import {
  buildGeminiBody,
  buildGeminiCachePayload,
  createStreamState,
  geminiApiRoot,
  geminiFinishReason,
  geminiModelId,
  geminiUsageChunk,
  mapGeminiMessages,
  mapGeminiTools,
  reduceGeminiChunk,
} from '../gemini';
import { ExplicitCacheRuntime, applyExplicitAnthropicBody, applyExplicitOpenAIBody } from '../cache/explicit-runtime';
import { applyHintDisables, degradeAnthropicHints, degradeGeminiHints, degradeOpenAIHints } from '../cache/request-hints';
import { buildCachePlan, readCachePolicyConfig } from '../cache/policy';
import { createProvider } from '../provider';

const sys = (content: string): LLMMessage => ({ role: 'system', content });
const user = (content: string): LLMMessage => ({ role: 'user', content });

function toolDef(name: string): ToolDef {
  return {
    version: '2.0.0',
    permissions: [],
    sideEffect: 'external',
    outputSchema: {},
    name,
    description: `${name} tool`,
    parameters: { type: 'object', properties: { q: { type: 'string' } } },
    handler: async () => ({ ok: true }),
  };
}

function explicitPlan(family: 'gemini' | 'qwen' | 'kimi', overrides: Partial<ChatCachePlan> = {}): ChatCachePlan {
  return {
    explicitResource: true,
    explicitFamily: family,
    explicitScopeKey: 'scope-1',
    prefixFingerprint: 'fp-1',
    ttl: '5m',
    estimatedPrefixTokens: 1200,
    ...overrides,
  };
}

async function collect(
  provider: ReturnType<typeof createProvider>,
  messages: LLMMessage[],
  model: string,
  opts: Record<string, unknown> = {},
): Promise<LLMChunk[]> {
  const out: LLMChunk[] = [];
  for await (const chunk of provider.chat(messages, { model, ...(opts as object) })) out.push(chunk);
  return out;
}

interface Captured {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

async function withMockServer(
  handler: (req: Captured, res: ServerResponse) => void,
): Promise<{ base: string; requests: Captured[]; close: () => Promise<void> }> {
  const requests: Captured[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (piece) => (raw += piece));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        body = {};
      }
      const captured: Captured = { method: req.method ?? '', path: String(req.url), headers: req.headers, body };
      requests.push(captured);
      handler(captured, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  const addr = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function sse(res: ServerResponse, frames: string[]): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  for (const frame of frames) res.write(frame);
  res.end();
}

function sseJson(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('gemini 协议纯函数：消息/工具映射、缓存载荷与请求体', () => {
  assert.equal(geminiApiRoot('https://generativelanguage.googleapis.com/v1beta/'), 'https://generativelanguage.googleapis.com');
  assert.equal(geminiModelId('models/gemini-2.5-flash'), 'gemini-2.5-flash');
  const mapped = mapGeminiMessages([
    sys('系统'),
    user('看这张图'),
    { role: 'user', content: '还有一张', images: ['data:image/png;base64,AAAA', 'https://x/a.jpg'] },
    {
      role: 'assistant',
      content: '我来读',
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
    },
    { role: 'tool', content: '文件内容', tool_call_id: 'call_1' },
    { role: 'assistant', content: '完成' },
  ]);
  assert.equal(mapped.systemInstruction?.parts[0].text, '系统');
  assert.deepEqual(
    mapped.contents.map((c) => c.role),
    ['user', 'model', 'user', 'model', 'user'],
  );
  assert.equal(mapped.contents[0].parts.length, 4);
  assert.deepEqual(mapped.contents[0].parts[2], { inlineData: { mimeType: 'image/png', data: 'AAAA' } });
  assert.deepEqual(mapped.contents[0].parts[3], { fileData: { fileUri: 'https://x/a.jpg' } });
  assert.equal(mapped.contents[1].parts[0].text, '我来读');
  assert.deepEqual(mapped.contents[1].parts[1].functionCall, { name: 'read_file', args: { path: 'a.ts' } });
  assert.deepEqual(mapped.contents[2].parts[0].functionResponse, { name: 'read_file', response: { content: '文件内容' } });
  assert.equal(mapped.contents[2].parts.length, 1);
  assert.equal(mapped.contents[3].parts[0].text, '完成');
  assert.equal(mapped.contents[4].parts[0].text, '请继续。');

  assert.deepEqual(
    mapGeminiTools([toolDef('zeta'), toolDef('alpha')])[0].functionDeclarations.map((d) => d.name),
    ['alpha', 'zeta'],
  );
  assert.equal(buildGeminiCachePayload([user('only user')]), null);
  const payload = buildGeminiCachePayload([sys('系统'), user('hi')], [toolDef('glob')]);
  assert.ok(payload?.systemInstruction);
  assert.equal(payload?.tools?.[0].functionDeclarations[0].name, 'glob');

  const plain = buildGeminiBody('gemini-2.5-flash', [sys('系统'), user('hi')], {
    tools: [toolDef('glob')],
    toolChoice: 'none',
    responseFormat: { type: 'json_object' },
  });
  assert.equal(plain.systemInstruction?.parts[0].text, '系统');
  assert.equal(plain.tools?.length, 1);
  assert.deepEqual(plain.toolConfig, { functionCallingConfig: { mode: 'NONE' } });
  assert.equal(plain.generationConfig.responseMimeType, 'application/json');

  const cached = buildGeminiBody('gemini-2.5-flash', [sys('系统'), user('hi')], {
    tools: [toolDef('glob')],
    cachePlan: explicitPlan('gemini', { explicitResourceId: 'cachedContents/c1' }),
  });
  assert.equal(cached.cachedContent, 'cachedContents/c1');
  assert.equal(cached.systemInstruction, undefined);
  assert.equal(cached.tools, undefined);
  assert.equal(cached.contents[0].role, 'user');
});

test('gemini 流归约：文本/thought/toolCall/finishReason/usage', () => {
  const st = createStreamState();
  const chunks = [
    ...reduceGeminiChunk(
      {
        modelVersion: 'gemini-2.5-flash-001',
        candidates: [{ content: { parts: [{ text: '想想', thought: true }, { text: '你好' }] } }],
        usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 2, cachedContentTokenCount: 1000 },
      },
      st,
    ),
    ...reduceGeminiChunk(
      {
        candidates: [
          {
            content: { parts: [{ functionCall: { name: 'glob', args: { pattern: '**/*.ts' } } }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 8, cachedContentTokenCount: 1000 },
      },
      st,
    ),
  ];
  assert.deepEqual(chunks[0], { type: 'model', model: 'gemini-2.5-flash-001' });
  assert.deepEqual(chunks[1], { type: 'reasoning', text: '想想' });
  assert.deepEqual(chunks[2], { type: 'delta', text: '你好' });
  const call = chunks.find((c) => c.type === 'tool_call') as { toolCall: { function: { name: string; arguments: string } } };
  assert.equal(call.toolCall.function.name, 'glob');
  assert.deepEqual(JSON.parse(call.toolCall.function.arguments), { pattern: '**/*.ts' });
  assert.equal(geminiFinishReason(st), 'tool_calls');
  const usage = geminiUsageChunk(st);
  assert.deepEqual([usage?.input, usage?.output, usage?.cachedInput, usage?.missInput], [1200, 8, 1000, 200]);
});

test('显式资源运行时：Gemini acquire 创建/复用/释放，失败回落 automatic', async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  let failCreate = false;
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    requests.push({ url, init });
    if (url.endsWith('/v1beta/cachedContents')) {
      if (failCreate) return new Response(JSON.stringify({ error: { message: 'cachedContents unsupported' } }), { status: 400 });
      return new Response(
        JSON.stringify({
          name: 'cachedContents/res-1',
          expireTime: new Date(Date.now() + 3_600_000).toISOString(),
          usageMetadata: { totalTokenCount: 2048 },
        }),
        { status: 200 },
      );
    }
    if (init?.method === 'DELETE') return new Response('{}', { status: 200 });
    return new Response('{}', { status: 404 });
  };
  const runtime = new ExplicitCacheRuntime({
    providerId: 'google',
    protocol: 'gemini',
    apiKey: 'k-gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/',
    fetchImpl,
  });
  const messages = [sys('长系统提示'), user('hi')];
  const first = await runtime.prepare({ model: 'gemini-2.5-flash', messages, plan: explicitPlan('gemini') });
  assert.equal(first?.explicitResource, true);
  assert.equal(first?.explicitResourceId, 'cachedContents/res-1');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://generativelanguage.googleapis.com/v1beta/cachedContents');
  assert.equal(requests[0].init?.method, 'POST');
  assert.deepEqual(requests[0].init?.headers, { 'Content-Type': 'application/json', 'x-goog-api-key': 'k-gemini' });
  const createBody = JSON.parse(String(requests[0].init?.body));
  assert.equal(createBody.model, 'models/gemini-2.5-flash');
  assert.equal(createBody.ttl, '300s');
  assert.equal(createBody.systemInstruction.parts[0].text, '长系统提示');
  assert.equal(createBody.contents, undefined);

  const second = await runtime.prepare({ model: 'gemini-2.5-flash', messages, plan: explicitPlan('gemini') });
  assert.equal(second?.explicitResourceId, 'cachedContents/res-1');
  assert.equal(requests.length, 1, '同会话同前缀应复用已有 cachedContents 资源');
  assert.equal(runtime.stats().gemini?.created, 1);
  assert.equal(runtime.stats().gemini?.reused, 1);

  await runtime.releasePlan(second);
  assert.equal(requests[1].url, 'https://generativelanguage.googleapis.com/v1beta/cachedContents/res-1');
  assert.equal(requests[1].init?.method, 'DELETE');
  assert.equal(runtime.stats().gemini?.deleted, 1);

  failCreate = true;
  const fallback = await runtime.prepare({
    model: 'gemini-2.5-flash',
    messages,
    plan: explicitPlan('gemini', { explicitScopeKey: 'scope-2' }),
  });
  assert.equal(fallback?.explicitResource, false);
  assert.equal(fallback?.explicitResourceId, undefined);

  const noPayload = await runtime.prepare({ model: 'gemini-2.5-flash', messages: [user('无系统提示')], plan: explicitPlan('gemini') });
  assert.equal(noPayload?.explicitResource, false);

  const mismatch = new ExplicitCacheRuntime({
    providerId: 'google',
    protocol: 'openai',
    apiKey: 'k',
    baseUrl: 'https://example.invalid',
    fetchImpl,
  });
  const mismatched = await mismatch.prepare({ model: 'gemini-2.5-flash', messages, plan: explicitPlan('gemini') });
  assert.equal(mismatched?.explicitResource, false);
});

test('显式资源运行时：Qwen/Kimi 内联请求体注入与无 system 回落', async () => {
  const qwen = new ExplicitCacheRuntime({ providerId: 'dashscope', protocol: 'openai', apiKey: 'k', baseUrl: 'https://dashscope.invalid' });
  const qwenPlan = await qwen.prepare({
    model: 'qwen-plus',
    messages: [sys('长系统'), user('hi')],
    plan: explicitPlan('qwen', { ttl: '1h' }),
  });
  assert.equal(qwenPlan?.explicitResource, true);
  const qwenBody = applyExplicitOpenAIBody(
    {
      model: 'qwen-plus',
      messages: [
        { role: 'system', content: '长系统' },
        { role: 'user', content: 'hi' },
      ],
    },
    qwenPlan,
  );
  assert.deepEqual(qwenBody.prompt_cache_options, { mode: 'explicit', ttl: '1h' });
  assert.deepEqual((qwenBody.messages as { content: unknown }[])[0].content, [
    { type: 'text', text: '长系统', cache_control: { type: 'ephemeral', ttl: '1h' } },
  ]);
  const qwenNoSystem = await qwen.prepare({ model: 'qwen-plus', messages: [user('hi')], plan: explicitPlan('qwen') });
  assert.equal(qwenNoSystem?.explicitResource, false);

  const kimi = new ExplicitCacheRuntime({ providerId: 'moonshot', protocol: 'openai', apiKey: 'k', baseUrl: 'https://kimi.invalid' });
  const kimiPlan = await kimi.prepare({ model: 'kimi-k2', messages: [sys('长系统'), user('hi')], plan: explicitPlan('kimi') });
  assert.equal(kimiPlan?.explicitResource, true);
  const kimiBody = applyExplicitOpenAIBody({ model: 'kimi-k2', messages: [] }, kimiPlan);
  assert.deepEqual(kimiBody.prompt_cache_options, { mode: 'implicit', ttl: '5m' });

  const kimiAnthropic = new ExplicitCacheRuntime({
    providerId: 'moonshot',
    protocol: 'anthropic',
    apiKey: 'k',
    baseUrl: 'https://kimi.invalid',
  });
  const kimiAnthropicPlan = await kimiAnthropic.prepare({
    model: 'kimi-k2',
    messages: [user('hi')],
    plan: explicitPlan('kimi', { ttl: '1h' }),
  });
  const anthropicBody = applyExplicitAnthropicBody({ model: 'kimi-k2' }, kimiAnthropicPlan);
  assert.deepEqual(anthropicBody.cache_control, { type: 'ephemeral', ttl: '1h' });
});

test('策略门控：explicitResources 开关、协议匹配、最小前缀与降级记忆', () => {
  const cfg = readCachePolicyConfig((key, fallback) => (key === 'cache.l3' ? { policy: 'auto', explicitResources: true } : fallback));
  assert.equal(cfg.explicitResources, true);
  const base = {
    sessionKey: 's-1',
    fingerprint: 'fp-1',
    estimatedRequestTokens: 2000,
    policy: { enabled: true, policy: 'auto' as const, explicitResources: true },
  };
  const gemini = buildCachePlan({ ...base, providerId: 'google', protocol: 'gemini', model: 'gemini-2.5-flash' }).plan;
  assert.equal(gemini.explicitResource, true);
  assert.equal(gemini.explicitFamily, 'gemini');
  assert.ok(gemini.explicitScopeKey?.startsWith('mh_'));

  const off = buildCachePlan({
    ...base,
    providerId: 'google',
    protocol: 'gemini',
    model: 'gemini-2.5-flash',
    policy: { enabled: true, policy: 'auto' },
  }).plan;
  assert.equal(off.explicitResource, false);
  assert.equal(off.explicitFamily, undefined);

  const mismatch = buildCachePlan({ ...base, providerId: 'google', protocol: 'openai', model: 'gemini-2.5-flash' }).plan;
  assert.equal(mismatch.explicitResource, false);

  const belowMin = buildCachePlan({
    ...base,
    providerId: 'google',
    protocol: 'gemini',
    model: 'gemini-2.5-flash',
    estimatedRequestTokens: 100,
  }).plan;
  assert.equal(belowMin.explicitResource, false);

  const disabled = buildCachePlan({
    ...base,
    providerId: 'google',
    protocol: 'gemini',
    model: 'gemini-2.5-flash',
    disabledHints: ['explicitResource'],
  }).plan;
  assert.equal(disabled.explicitResource, false);

  const qwen = buildCachePlan({ ...base, providerId: 'dashscope', protocol: 'openai', model: 'qwen-plus' }).plan;
  assert.equal(qwen.explicitFamily, 'qwen');
  const kimiAnthropic = buildCachePlan({ ...base, providerId: 'moonshot', protocol: 'anthropic', model: 'kimi-k2' }).plan;
  assert.equal(kimiAnthropic.explicitFamily, 'kimi');
  const kimiOpenAI = buildCachePlan({ ...base, providerId: 'moonshot', protocol: 'openai', model: 'kimi-k2' }).plan;
  assert.equal(kimiOpenAI.explicitFamily, 'kimi');

  const cleared = applyHintDisables(
    { explicitResource: true, explicitResourceId: 'cachedContents/c1', disabledHints: [] },
    'provider-a',
    'model-a',
  );
  assert.equal(cleared.explicitResource, true, '未命中的路由不应误伤显式资源');
  const explicitQwen: ChatCachePlan = explicitPlan('qwen', { explicitResourceId: 'inline:qwen:fp' });
  const degraded = degradeOpenAIHints(explicitQwen, '400 unknown field: prompt_cache_options');
  assert.equal(degraded?.explicitResource, false);
  assert.equal(degraded?.explicitResourceId, undefined);
  assert.ok(degraded?.disabledHints?.includes('explicitResource'));

  const geminiDegraded = degradeGeminiHints(
    explicitPlan('gemini', { explicitResourceId: 'cachedContents/c1' }),
    'Unknown name "cachedContent"',
  );
  assert.equal(geminiDegraded?.explicitResource, false);
  assert.equal(geminiDegraded?.explicitResourceId, undefined);

  const anthropicDegraded = degradeAnthropicHints(
    explicitPlan('kimi', { explicitResourceId: 'inline:kimi:fp' }),
    'cache_control: Extra inputs are not permitted',
  );
  assert.equal(anthropicDegraded?.explicitResource, false);
  assert.ok(anthropicDegraded?.disabledHints?.includes('explicitResource'));
});

test('Gemini 原生端点主链：cachedContents 创建→cachedContent 引用→复用→SSE 文本/usage', async () => {
  const server = await withMockServer((req, res) => {
    if (req.path === '/v1beta/cachedContents' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          name: 'cachedContents/g1',
          expireTime: new Date(Date.now() + 3_600_000).toISOString(),
          usageMetadata: { totalTokenCount: 2048 },
        }),
      );
      return;
    }
    if (req.path.startsWith('/v1beta/models/gemini-2.5-flash:streamGenerateContent')) {
      sse(res, [
        sseJson({
          modelVersion: 'gemini-2.5-flash-001',
          candidates: [{ content: { role: 'model', parts: [{ text: 'hi' }] } }],
          usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 5, cachedContentTokenCount: 1000 },
        }),
        sseJson({
          candidates: [{ content: { role: 'model', parts: [{ text: '!' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 6, cachedContentTokenCount: 1000 },
        }),
      ]);
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  try {
    const provider = createProvider({
      id: 'gemini-live',
      baseUrl: `${server.base}/v1beta`,
      apiKey: 'k-gemini',
      model: 'gemini-2.5-flash',
      protocol: 'gemini',
    });
    const messages = [sys('长系统提示'), user('在吗')];
    const chunks = await collect(provider, messages, 'gemini-2.5-flash', { cachePlan: explicitPlan('gemini') });
    assert.equal(
      chunks
        .filter((c) => c.type === 'delta')
        .map((c) => (c as { text: string }).text)
        .join(''),
      'hi!',
    );
    const usage = chunks.find((c) => c.type === 'usage') as { input: number; output: number; cachedInput?: number };
    assert.deepEqual([usage.input, usage.output, usage.cachedInput], [1200, 6, 1000]);
    const done = chunks[chunks.length - 1] as { type: string; reason: string };
    assert.equal(done.type, 'done');
    assert.equal(done.reason, 'stop');

    const creates = server.requests.filter((r) => r.path === '/v1beta/cachedContents');
    assert.equal(creates.length, 1);
    assert.equal(creates[0].headers['x-goog-api-key'], 'k-gemini');
    assert.equal(creates[0].body.model, 'models/gemini-2.5-flash');
    assert.equal(creates[0].body.ttl, '300s');
    const streamCalls = server.requests.filter((r) => r.path.includes(':streamGenerateContent'));
    assert.equal(streamCalls.length, 1);
    assert.equal(streamCalls[0].headers['x-goog-api-key'], 'k-gemini');
    assert.equal(streamCalls[0].body.cachedContent, 'cachedContents/g1');
    assert.equal(streamCalls[0].body.systemInstruction, undefined);

    await collect(provider, messages, 'gemini-2.5-flash', { cachePlan: explicitPlan('gemini') });
    assert.equal(server.requests.filter((r) => r.path === '/v1beta/cachedContents').length, 1, '同一 provider 实例复用显式资源');
    assert.equal(server.requests.filter((r) => r.path.includes(':streamGenerateContent')).length, 2);
  } finally {
    await server.close();
  }
});

test('Gemini 400 拒绝 cachedContent 时释放远程资源并回落自动缓存重试', async () => {
  const server = await withMockServer((req, res) => {
    if (req.path === '/v1beta/cachedContents' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          name: 'cachedContents/g2',
          expireTime: new Date(Date.now() + 3_600_000).toISOString(),
          usageMetadata: { totalTokenCount: 2048 },
        }),
      );
      return;
    }
    if (req.path.startsWith('/v1beta/models/gemini-2.5-flash:streamGenerateContent')) {
      if (req.body.cachedContent) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown name "cachedContent": Cannot find field.' } }));
        return;
      }
      sse(res, [
        sseJson({
          candidates: [{ content: { role: 'model', parts: [{ text: 'fallback' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 3 },
        }),
      ]);
      return;
    }
    if (req.method === 'DELETE' && req.path.startsWith('/v1beta/cachedContents/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  try {
    const provider = createProvider({
      id: 'gemini-degrade-test',
      baseUrl: server.base,
      apiKey: 'k-gemini',
      model: 'gemini-2.5-flash',
      protocol: 'gemini',
    });
    const chunks = await collect(provider, [sys('长系统提示'), user('在吗')], 'gemini-2.5-flash', {
      cachePlan: explicitPlan('gemini', { explicitScopeKey: 'scope-degrade', prefixFingerprint: 'fp-degrade' }),
    });
    assert.equal(
      chunks
        .filter((c) => c.type === 'delta')
        .map((c) => (c as { text: string }).text)
        .join(''),
      'fallback',
    );
    const streamCalls = server.requests.filter((r) => r.path.includes(':streamGenerateContent'));
    assert.equal(streamCalls.length, 2);
    assert.equal(streamCalls[0].body.cachedContent, 'cachedContents/g2');
    assert.equal(streamCalls[1].body.cachedContent, undefined);
    assert.equal((streamCalls[1].body.systemInstruction as { parts?: { text?: string }[] } | undefined)?.parts?.[0]?.text, '长系统提示');
    await waitFor(() => server.requests.some((r) => r.method === 'DELETE' && r.path === '/v1beta/cachedContents/g2'));
  } finally {
    await server.close();
  }
});

test('Qwen/Kimi 显式缓存经 provider 主链注入 OpenAI 与 Anthropic 请求体', async () => {
  const server = await withMockServer((req, res) => {
    if (req.path.endsWith('/chat/completions')) {
      sse(res, [
        sseJson({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
        'data: [DONE]\n\n',
      ]);
      return;
    }
    if (req.path === '/v1/messages') {
      sse(res, [
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
        'data: {"type":"content_block_stop","index":0}\n\n',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
        'data: {"type":"message_stop"}\n\n',
      ]);
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  try {
    const qwen = createProvider({
      id: 'qwen-chain',
      baseUrl: server.base,
      apiKey: 'k-qwen',
      model: 'qwen-plus',
      protocol: 'openai',
    });
    await collect(qwen, [sys('长系统提示'), user('hi')], 'qwen-plus', { cachePlan: explicitPlan('qwen', { ttl: '1h' }) });
    const qwenReq = server.requests.find((r) => r.path.endsWith('/chat/completions'));
    assert.ok(qwenReq);
    assert.deepEqual(qwenReq.body.prompt_cache_options, { mode: 'explicit', ttl: '1h' });
    assert.deepEqual((qwenReq.body.messages as { content: unknown }[])[0].content, [
      { type: 'text', text: '长系统提示', cache_control: { type: 'ephemeral', ttl: '1h' } },
    ]);

    const kimi = createProvider({
      id: 'kimi-chain',
      baseUrl: server.base,
      apiKey: 'k-kimi',
      model: 'kimi-k2',
      protocol: 'openai',
    });
    await collect(kimi, [sys('长系统提示'), user('hi')], 'kimi-k2', { cachePlan: explicitPlan('kimi') });
    const kimiReq = server.requests.filter((r) => r.path.endsWith('/chat/completions')).at(-1);
    assert.deepEqual(kimiReq?.body.prompt_cache_options, { mode: 'implicit', ttl: '5m' });

    const kimiAnthropic = createProvider({
      id: 'kimi-chain-anthropic',
      baseUrl: server.base,
      apiKey: 'k-kimi',
      model: 'kimi-k2',
      protocol: 'anthropic',
    });
    await collect(kimiAnthropic, [sys('长系统提示'), user('hi')], 'kimi-k2', { cachePlan: explicitPlan('kimi', { ttl: '1h' }) });
    const anthropicReq = server.requests.find((r) => r.path === '/v1/messages');
    assert.deepEqual(anthropicReq?.body.cache_control, { type: 'ephemeral', ttl: '1h' });
    assert.equal(anthropicReq?.headers['x-api-key'], 'k-kimi');
  } finally {
    await server.close();
  }
});
