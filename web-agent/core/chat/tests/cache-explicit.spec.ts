import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExplicitCacheManager } from '../cache/explicit-manager';
import type { ExplicitCacheSpec, ExplicitCacheTransport, ExplicitCreateResult, ExplicitRenewResult } from '../cache/explicit-types';
import { GeminiCachedContentTransport, geminiCachedContentBody, geminiResourcePath } from '../cache/gemini-cached-content';
import {
  InlineCacheTransport,
  applyKimiAnthropicCacheTtl,
  applyKimiCacheTtl,
  applyQwenExplicitCache,
} from '../cache/inline-explicit-cache';

interface MockTransport extends ExplicitCacheTransport {
  calls: string[];
  failCreate: boolean;
  failRenew: boolean;
}

function mockTransport(now: () => number): MockTransport {
  let seq = 0;
  const transport: MockTransport = {
    family: 'gemini',
    remote: true,
    calls: [],
    failCreate: false,
    failRenew: false,
    async create(spec): Promise<ExplicitCreateResult> {
      transport.calls.push(`create:${spec.sessionKey}:${spec.prefixHash}`);
      if (transport.failCreate) throw new Error('provider down');
      seq++;
      return { id: `cachedContents/r${seq}`, expiresAt: now() + spec.ttlSeconds * 1000 };
    },
    async renew(id, ttlSeconds): Promise<ExplicitRenewResult> {
      transport.calls.push(`renew:${id}:${ttlSeconds}`);
      if (transport.failRenew) throw new Error('renew rejected');
      return { expiresAt: now() + ttlSeconds * 1000 };
    },
    async remove(id): Promise<void> {
      transport.calls.push(`remove:${id}`);
    },
  };
  return transport;
}

function spec(overrides: Partial<ExplicitCacheSpec> = {}): ExplicitCacheSpec {
  return {
    family: 'gemini',
    providerId: 'google',
    model: 'gemini-2.5-flash',
    sessionKey: 'session-a',
    prefixHash: 'prefix-1',
    ttlSeconds: 300,
    inputTokens: 2000,
    ...overrides,
  };
}

test('explicit manager creates once, reuses per scope, and isolates sessions', async () => {
  const now = 1_000_000;
  const transport = mockTransport(() => now);
  const manager = new ExplicitCacheManager({ transport, now: () => now });
  const first = await manager.acquire(spec());
  assert.equal(first.ok, true);
  assert.equal(first.reused, false);
  const second = await manager.acquire(spec());
  assert.equal(second.ok, true);
  assert.equal(second.reused, true);
  const third = await manager.acquire(spec({ sessionKey: 'session-b' }));
  assert.equal(third.ok, true);
  assert.equal(third.ok ? third.reused : undefined, false);
  const stats = manager.stats();
  assert.equal(stats.created, 2);
  assert.equal(stats.reused, 1);
  assert.equal(stats.active, 2);
  assert.deepEqual(
    transport.calls.filter((call) => call.startsWith('create:')),
    ['create:session-a:prefix-1', 'create:session-b:prefix-1'],
  );
  assert.equal(await manager.clearSession('session-a'), 1);
  assert.equal(manager.resources().length, 1);
  assert.deepEqual(
    transport.calls.filter((call) => call.startsWith('remove:')),
    ['remove:cachedContents/r1'],
  );
  assert.equal(manager.stats().deleted, 1);
});

test('explicit manager renews near expiry and survives renewal failure', async () => {
  let now = 1_000_000;
  const transport = mockTransport(() => now);
  const manager = new ExplicitCacheManager({ transport, now: () => now });
  const first = await manager.acquire(spec());
  assert.equal(first.ok, true);
  now += 250_000; // 剩余 50s，低于 20% 续期阈值
  const renewed = await manager.acquire(spec());
  assert.equal(renewed.ok, true);
  assert.equal(renewed.reused, true);
  assert.equal(renewed.renewed, true);
  assert.deepEqual(transport.calls, ['create:session-a:prefix-1', 'renew:cachedContents/r1:300']);
  now += 250_000;
  transport.failRenew = true;
  const fallback = await manager.acquire(spec());
  assert.equal(fallback.ok, true);
  assert.equal(fallback.reused, true);
  assert.equal(fallback.renewed, false);
  assert.equal(manager.stats().created, 1);
});

test('explicit manager sweeps expired resources and recreates on next acquire', async () => {
  let now = 1_000_000;
  const transport = mockTransport(() => now);
  const manager = new ExplicitCacheManager({ transport, now: () => now });
  await manager.acquire(spec({ ttlSeconds: 60 }));
  now += 61_000;
  assert.equal(await manager.sweep(), 1);
  assert.equal(manager.stats().expired, 1);
  assert.equal(manager.resources().length, 0);
  assert.deepEqual(transport.calls, ['create:session-a:prefix-1', 'remove:cachedContents/r1']);
  const recreated = await manager.acquire(spec({ ttlSeconds: 60 }));
  assert.equal(recreated.ok, true);
  assert.equal(recreated.reused, false);
  assert.equal(manager.stats().created, 2);
});

test('explicit manager falls back to automatic cache when create fails and retries later', async () => {
  const now = 1_000_000;
  const transport = mockTransport(() => now);
  transport.failCreate = true;
  const manager = new ExplicitCacheManager({ transport, now: () => now });
  const failed = await manager.acquire(spec());
  assert.equal(failed.ok, false);
  assert.equal(failed.fallback, 'automatic');
  assert.match(failed.reason, /provider down/);
  assert.equal(manager.stats().failed, 1);
  transport.failCreate = false;
  const recovered = await manager.acquire(spec());
  assert.equal(recovered.ok, true);
  assert.equal(manager.stats().created, 1);
});

test('explicit manager rejects family mismatch and enforces maxResources', async () => {
  const now = 1_000_000;
  const transport = mockTransport(() => now);
  const manager = new ExplicitCacheManager({ transport, now: () => now, maxResources: 1 });
  const mismatch = await manager.acquire(spec({ family: 'qwen' }));
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.reason, /EXPLICIT_FAMILY_MISMATCH/);
  await manager.acquire(spec({ sessionKey: 'a' }));
  await manager.acquire(spec({ sessionKey: 'b' }));
  assert.equal(manager.stats().active, 1);
  assert.equal(manager.stats().expired, 1);
  assert.equal(manager.resources()[0]?.sessionKey, 'b');
});

test('explicit manager meters storage token-ms and cost for active leases', async () => {
  let now = 0;
  const transport = mockTransport(() => now);
  const manager = new ExplicitCacheManager({ transport, now: () => now });
  const acquired = await manager.acquire(spec({ ttlSeconds: 3600, inputTokens: 1_000_000, storagePricePerMTokHour: 1 }));
  assert.equal(acquired.ok, true);
  now = 1_800_000;
  let stats = manager.stats();
  assert.equal(stats.storageTokenMs, 1_000_000 * 1_800_000);
  assert.ok(Math.abs(stats.storageCostUsd - 0.5) < 1e-9);
  assert.equal(await manager.release(acquired.ok ? acquired.resource.key : ''), true);
  assert.equal(await manager.release(acquired.ok ? acquired.resource.key : ''), false);
  now = 3_600_000;
  stats = manager.stats();
  assert.equal(stats.storageTokenMs, 1_000_000 * 1_800_000);
  assert.ok(Math.abs(stats.storageCostUsd - 0.5) < 1e-9);
});

test('gemini cachedContents transport speaks v1beta create/renew/delete', async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    requests.push({ url, init });
    if (url.endsWith('/v1beta/cachedContents')) {
      return new Response(
        JSON.stringify({ name: 'cachedContents/abc', expireTime: '2026-12-19T22:00:00Z', usageMetadata: { totalTokenCount: 4096 } }),
        { status: 200 },
      );
    }
    if (url.includes('?updateMask=ttl')) {
      return new Response(JSON.stringify({ name: 'cachedContents/abc', expireTime: '2026-12-19T23:00:00Z' }), { status: 200 });
    }
    if (url.includes('cachedContents/bad')) {
      return new Response(JSON.stringify({ error: { message: 'bad cached content' } }), { status: 400 });
    }
    if (init?.method === 'DELETE') return new Response('{}', { status: 200 });
    return new Response(JSON.stringify({ error: { message: 'bad cached content' } }), { status: 400 });
  };
  const transport = new GeminiCachedContentTransport({ apiKey: 'test-key', fetchImpl });
  const created = await transport.create(spec({ inputTokens: 1000, payload: { contents: [{ role: 'user', parts: [{ text: 'doc' }] }] } }));
  assert.equal(created.id, 'cachedContents/abc');
  assert.equal(created.inputTokens, 4096);
  assert.equal(created.expiresAt, Date.parse('2026-12-19T22:00:00Z'));
  const first = requests[0];
  assert.equal(first?.url, 'https://generativelanguage.googleapis.com/v1beta/cachedContents');
  assert.equal(first?.init?.method, 'POST');
  assert.deepEqual(first?.init?.headers, { 'Content-Type': 'application/json', 'x-goog-api-key': 'test-key' });
  const body = JSON.parse(String(first?.init?.body));
  assert.equal(body.model, 'models/gemini-2.5-flash');
  assert.equal(body.ttl, '300s');
  assert.equal(body.contents[0].parts[0].text, 'doc');
  const renewed = await transport.renew('cachedContents/abc', 3600);
  assert.equal(renewed.expiresAt, Date.parse('2026-12-19T23:00:00Z'));
  assert.equal(requests[1]?.url, 'https://generativelanguage.googleapis.com/v1beta/cachedContents/abc?updateMask=ttl');
  assert.equal(requests[1]?.init?.method, 'PATCH');
  assert.deepEqual(JSON.parse(String(requests[1]?.init?.body)), { ttl: '3600s' });
  await transport.remove('cachedContents/abc');
  assert.equal(requests[2]?.init?.method, 'DELETE');
  assert.equal(requests[2]?.url, 'https://generativelanguage.googleapis.com/v1beta/cachedContents/abc');
  await assert.rejects(() => transport.remove('cachedContents/bad'), /GEMINI_CACHE_HTTP_400/);
});

test('gemini helpers validate payload and encode path segments', () => {
  assert.equal(geminiResourcePath('cachedContents/a b/c'), 'cachedContents/a%20b/c');
  assert.throws(() => geminiCachedContentBody(spec()), /GEMINI_CACHE_PAYLOAD_REQUIRED/);
});

test('qwen explicit body adds system breakpoint and explicit options without mutating input', () => {
  const original = {
    model: 'qwen4-max',
    messages: [
      { role: 'system', content: 'long prefix' },
      { role: 'user', content: 'hi' },
    ],
  };
  const body = applyQwenExplicitCache(original, '1h');
  assert.deepEqual(body.prompt_cache_options, { mode: 'explicit', ttl: '1h' });
  const messages = body.messages as { role: string; content: unknown }[];
  assert.deepEqual(messages[0]?.content, [{ type: 'text', text: 'long prefix', cache_control: { type: 'ephemeral', ttl: '1h' } }]);
  assert.equal(original.messages[0]?.content, 'long prefix');
  assert.equal(messages[1]?.content, 'hi');
  const noSystem = applyQwenExplicitCache({ messages: [{ role: 'user', content: 'hi' }] }, '5m');
  assert.equal((noSystem.messages as unknown[]).length, 1);
});

test('kimi cache body builders set documented TTL fields', () => {
  assert.deepEqual(applyKimiCacheTtl({ model: 'kimi-k3' }, '1h').prompt_cache_options, { mode: 'implicit', ttl: '1h' });
  assert.deepEqual(applyKimiAnthropicCacheTtl({ model: 'kimi-k3' }, '5m').cache_control, { type: 'ephemeral', ttl: '5m' });
});

test('inline transport keeps leases local and has no remote deletion', async () => {
  let now = 2_000_000;
  const transport = new InlineCacheTransport('qwen', () => now);
  const manager = new ExplicitCacheManager({ transport, now: () => now });
  const base = spec({ family: 'qwen', providerId: 'dashscope', model: 'qwen4-max', ttlSeconds: 300 });
  const first = await manager.acquire(base);
  assert.equal(first.ok, true);
  assert.equal(first.reused, false);
  const released = await manager.release(first.ok ? first.resource.key : '');
  assert.equal(released, true);
  await manager.acquire(base);
  assert.equal(manager.stats().created, 2);
  now += 400_000;
  assert.equal(await manager.sweep(), 1);
  assert.equal(manager.stats().expired, 1);
  assert.equal(manager.stats().deleted, 1);
});
