import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginContext, ToolContext, ToolDef } from '../../../kernel/plugin-api';
import { SiteRateLimiter } from '../rate-limit';
import { registerSearchTools } from '../register';
import type { SearchToolDeps } from '../tools';

function toolsOf(deps: SearchToolDeps): Record<string, ToolDef> {
  const tools: Record<string, ToolDef> = {};
  const ctx = {
    register: (entry: { kind: string; tool?: ToolDef }) => {
      if (entry.kind === 'tool' && entry.tool) tools[entry.tool.name] = entry.tool;
    },
  } as unknown as PluginContext;
  registerSearchTools(ctx, deps);
  return tools;
}

function mockTctx() {
  const store = new Map<string, unknown>();
  const steps: string[] = [];
  const tctx = {
    tenantId: 't1',
    turn: 1,
    traceId: 'trace-1',
    cache: {
      makeKey: (parts: unknown[]) => parts.join('|'),
      l2Get: (key: string) =>
        store.has(key) ? { hit: true as const, value: store.get(key), meta: { ttlRemainingMs: 60_000, hits: 1 } } : { hit: false as const },
      l2Set: (key: string, value: unknown) => void store.set(key, value),
    },
    trace: {
      startStep: (input: { name: string }) => ({
        finish: (info: { outputSummary?: string }) => void steps.push(`${input.name}:${info.outputSummary ?? ''}`),
      }),
    },
  } as unknown as ToolContext;
  return { tctx, store, steps };
}

function depsWithCounter(counter: { calls: number }): SearchToolDeps {
  return {
    searchProvider: () => 'searxng',
    runSearch: async (query) => {
      counter.calls++;
      return [
        {
          title: `${query} 官方说明`,
          url: 'https://docs.example.com/guide?utm_source=x',
          snippet: `${query} 的官方权威说明，包含完整用法与限制条件，适合开发者参考。`,
        },
        { title: `${query} 二手转载`, url: 'https://blog.example.com/post', snippet: '简短摘要' },
      ];
    },
    fetchDoc: async (url) => ({
      finalUrl: url,
      contentType: 'text/html',
      body: '<html><title>Doc</title><body>hello</body></html>',
      bytes: 60,
      redirected: 0,
    }),
    htmlToText: (_html, _mode) => 'hello world plain text content',
    extractTitle: () => 'Doc Title',
    limiter: new SiteRateLimiter({ minIntervalMs: 0, maxPerHost: 5, maxTotal: 10 }),
  };
}

test('web_search 质量重排输出 score/domain，支持 cache_mode only/refresh 与 TTL', async () => {
  const counter = { calls: 0 };
  const tool = toolsOf(depsWithCounter(counter)).web_search!;
  const { tctx, store, steps } = mockTctx();

  const missOnly = await tool.handler!({ query: 'agent memory', cache_mode: 'only' }, tctx);
  assert.equal(missOnly.ok, true);
  assert.equal((missOnly.data as { cacheOnly?: boolean }).cacheOnly, true);
  assert.equal(counter.calls, 0, 'cache_mode=only 未命中绝不能发网络');

  const r1 = await tool.handler!({ query: 'agent memory', cache_ttl: 120 }, tctx);
  assert.equal(r1.ok, true);
  const data1 = r1.data as { results: Array<{ score: number; domain: string }>; cacheHit: boolean };
  assert.equal(data1.cacheHit, false);
  assert.equal(counter.calls, 1);
  assert.ok(data1.results[0]!.score >= data1.results[data1.results.length - 1]!.score);
  assert.equal(data1.results[0]!.domain, 'docs.example.com');
  assert.ok(store.size === 1);

  const r2 = await tool.handler!({ query: 'agent memory' }, tctx);
  assert.equal((r2.data as { cacheHit: boolean }).cacheHit, true);
  assert.equal(counter.calls, 1, '默认模式命中缓存不重复请求');
  assert.ok(steps.some((s) => s.startsWith('L2:')));

  await tool.handler!({ query: 'agent memory', cache_mode: 'refresh' }, tctx);
  assert.equal(counter.calls, 2, 'refresh 模式必须跳过缓存回源');
});

test('web_fetch 走站点限速与规范化 URL 缓存键，cache_mode=only 未命中不发请求', async () => {
  const counter = { calls: 0 };
  const deps = depsWithCounter(counter);
  deps.fetchDoc = async (url) => {
    counter.calls++;
    return { finalUrl: url, contentType: 'text/html', body: '<html><title>T</title><body>x</body></html>', bytes: 40, redirected: 0 };
  };
  const tool = toolsOf(deps).web_fetch!;
  const { tctx } = mockTctx();
  const r = await tool.handler!({ url: 'https://example.com/Docs?a=1&utm_campaign=abc' }, tctx);
  assert.equal(r.ok, true);
  assert.equal((r.data as { title?: string }).title, 'Doc Title');
  const rOnly = await tool.handler!({ url: 'https://example.com/other', cache_mode: 'only' }, tctx);
  assert.equal(rOnly.ok, false);
  assert.equal(counter.calls, 1);
});

test('research_verify 工具经限速抓取与多源核验返回结构化证据与引用', async () => {
  const tool = toolsOf({
    ...depsWithCounter({ calls: 0 }),
    runSearch: async () => [
      { title: 'S1', url: 'https://s1.example.com/a', snippet: '证据' },
      { title: 'S2', url: 'https://s2.example.com/a', snippet: '证据' },
    ],
    fetchDoc: async (url) => ({
      finalUrl: url,
      contentType: 'text/plain',
      body: '权威报告指出 Node.js 20 内置测试运行器支持并发执行测试文件，官方文档提供了详细说明与示例代码。',
      bytes: 100,
      redirected: 0,
    }),
  }).research_verify!;
  const { tctx } = mockTctx();
  const res = await tool.handler!({ claim: 'Node.js 20 内置测试运行器支持并发执行测试' }, tctx);
  assert.equal(res.ok, true);
  const data = res.data as { verdict: string; citations: string[]; method: string; summary?: string };
  assert.equal(data.method, 'deterministic-heuristic');
  assert.equal(data.verdict, 'corroborated');
  assert.ok(data.citations.length === 2);
  assert.ok(data.summary?.includes('核验结论'));
});
