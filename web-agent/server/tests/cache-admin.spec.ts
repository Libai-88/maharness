/** 缓存管理 API（降级记忆 / 模型画像预览与持久化）的真实 HTTP 契约测试。 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const tmp = mkdtempSync(join(tmpdir(), 'mh-cache-admin-'));
const dataDir = join(tmp, 'data');
const pluginsDir = join(tmp, 'plugins');
mkdirSync(dataDir, { recursive: true });
mkdirSync(pluginsDir, { recursive: true });

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

const port = await freePort();
process.env.AGENT_ROOT = join(import.meta.dirname, '..', '..');
process.env.PORT = String(port);
process.env.AGENT_DATA_DIR = dataDir;
process.env.AGENT_USER_PLUGINS_DIR = pluginsDir;
process.env.SANDBOX_ROOT = join(tmp, 'workspace');
process.env.MAHARNESS_SECRET_KEY_ACL = '0';

const { startServer } = await import('../index');
const { refreshChatProviders } = await import('../routes/shared');
const base = `http://127.0.0.1:${port}`;
let started: Awaited<ReturnType<typeof startServer>> | undefined;

before(async () => {
  started = await startServer();
  started.store.upsertProvider({
    id: 'cp-provider',
    label: 'Cache Profile Provider',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'cp-secret',
    model: 'gpt-cp',
    protocol: 'openai',
  });
  started.store.upsertModel({
    providerId: 'cp-provider',
    modelId: 'gpt-cp',
    contextWindow: 128000,
    maxOutput: 8192,
    vision: 1,
    tools: 1,
    reasoning: 0,
    priceIn: 1,
    priceOut: 2,
    latencyMs: 100,
    privacyTier: 'local',
    riskLevel: 'low',
    source: 'pulled',
    enabled: 1,
  });
  refreshChatProviders(started.kernel, started.store);
});

after(async () => {
  started?.server.close();
  started?.closeEnvWatcher();
  await started?.runs.shutdown();
  started?.store.close();
  try {
    await started?.kernel.stop();
  } catch {
    /* 测试清理不影响断言结果 */
  }
  rmSync(tmp, { recursive: true, force: true });
});

describe('缓存降级记忆 API', () => {
  test('GET 从降级记忆文件恢复并列出路由，DELETE 支持按路由与全部清除，缺参 400', async () => {
    // 对话插件由加载器从独立目录装载，测试进程不能直接向其内存写入；通过它启动时登记的持久化文件注入初始记忆。
    const expiresAt = Date.now() + 3600_000;
    writeFileSync(
      join(started!.kernel.paths.data, 'cache-hints.json'),
      JSON.stringify({
        version: 1,
        routes: {
          'cp-provider|gpt-cp': { expiresAt, hints: ['promptCacheKey', 'retention'] },
          'other-provider|gpt-other': { expiresAt, hints: ['gpt56Explicit'] },
        },
      }),
      'utf8',
    );

    const listed = await fetch(`${base}/api/cache/hints`);
    assert.equal(listed.status, 200);
    const listBody = (await listed.json()) as {
      hints: Array<{ routeKey: string; providerId: string; model: string; hints: string[]; expiresInMs: number }>;
    };
    const route = listBody.hints.find((h) => h.providerId === 'cp-provider');
    assert.ok(route, `list body: ${JSON.stringify(listBody)}`);
    assert.deepEqual([...route.hints].sort(), ['promptCacheKey', 'retention']);
    assert.ok(route.expiresInMs > 0);
    assert.equal(
      listBody.hints.some((h) => h.providerId === 'other-provider'),
      true,
    );

    const partial = await fetch(`${base}/api/cache/hints?provider=cp-provider`, { method: 'DELETE' });
    assert.equal(partial.status, 400);

    const removed = await fetch(`${base}/api/cache/hints?provider=cp-provider&model=gpt-cp`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const removedBody = (await removed.json()) as { ok: boolean; hints: Array<{ providerId: string; model: string }> };
    assert.equal(removedBody.ok, true);
    assert.equal(
      removedBody.hints.some((h) => h.providerId === 'cp-provider'),
      false,
    );
    assert.equal(
      removedBody.hints.some((h) => h.providerId === 'other-provider'),
      true,
    );

    const cleared = await fetch(`${base}/api/cache/hints`, { method: 'DELETE' });
    assert.equal(cleared.status, 200);
    const clearedBody = (await cleared.json()) as { ok: boolean; hints: unknown[] };
    assert.equal(clearedBody.ok, true);
    assert.deepEqual(clearedBody.hints, []);
  });
});

describe('模型缓存画像 API', () => {
  test('预览接口返回生效画像与请求计划，不落库', async () => {
    const response = await fetch(`${base}/api/providers/cp-provider/cache-profile/preview?model=gpt-cp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        cacheProfile: {
          cacheUsageDialect: 'Gateway_Custom',
          cacheHintsDisabled: ['promptCacheKey'],
          cacheMinPrefixTokens: 900,
          cacheUsagePaths: ['/usage/gw_cache/read'],
        },
      }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      ok: boolean;
      cacheProfile: { cacheUsagePaths: string[]; cacheUsageDialect: string };
      effectiveProfile: {
        profile: { usageDialect: string; minPrefixTokens: number; hints: Record<string, unknown> };
        plan: { promptCacheKey: boolean; prefixFingerprint: string };
      };
    };
    assert.equal(body.ok, true);
    assert.deepEqual(body.cacheProfile.cacheUsagePaths, ['/usage/gw_cache/read']);
    assert.equal(body.cacheProfile.cacheUsageDialect, 'gateway_custom');
    assert.equal(body.effectiveProfile.profile.usageDialect, 'gateway_custom');
    assert.equal(body.effectiveProfile.profile.minPrefixTokens, 900);
    assert.equal(body.effectiveProfile.plan.promptCacheKey, false);

    const models = await fetch(`${base}/api/providers/cp-provider/models`);
    const modelsBody = (await models.json()) as { models: Array<{ modelId: string; cacheProfile?: unknown }> };
    assert.equal(modelsBody.models.find((m) => m.modelId === 'gpt-cp')?.cacheProfile ?? null, null);
  });

  test('PATCH 持久化画像、非法字段 400、null 清空', async () => {
    const read = async (): Promise<{
      models: Array<{ modelId: string; updatedAt: number; cacheProfile?: Record<string, unknown> | null }>;
    }> => {
      const response = await fetch(`${base}/api/providers/cp-provider/models`);
      assert.equal(response.status, 200);
      return (await response.json()) as {
        models: Array<{ modelId: string; updatedAt: number; cacheProfile?: Record<string, unknown> | null }>;
      };
    };
    const before = await read();
    const model = before.models.find((m) => m.modelId === 'gpt-cp');
    assert.ok(model);

    const patch = await fetch(`${base}/api/providers/cp-provider/models?model=gpt-cp`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        expectedUpdatedAt: model.updatedAt,
        cacheProfile: { cacheReadMultiplier: 0.25, cacheDefaultTtl: '1h', cacheUsagePaths: ['/usage/cached'] },
      }),
    });
    assert.equal(patch.status, 200);
    const patchBody = (await patch.json()) as {
      ok: boolean;
      cacheProfile: { cacheReadMultiplier: number; cacheDefaultTtl: string; cacheUsagePaths: string[] };
      effectiveProfile?: { profile: { pricing: { readMultiplier: number }; defaultTtl: string } };
    };
    assert.equal(patchBody.ok, true);
    assert.equal(patchBody.cacheProfile.cacheReadMultiplier, 0.25);
    assert.equal(patchBody.cacheProfile.cacheDefaultTtl, '1h');
    assert.deepEqual(patchBody.cacheProfile.cacheUsagePaths, ['/usage/cached']);
    assert.equal(patchBody.effectiveProfile?.profile.pricing.readMultiplier, 0.25);
    assert.equal(patchBody.effectiveProfile?.profile.defaultTtl, '1h');

    const afterPatch = await read();
    const saved = afterPatch.models.find((m) => m.modelId === 'gpt-cp');
    assert.ok(saved);
    assert.equal(saved.cacheProfile?.cacheReadMultiplier, 0.25);

    const invalid = await fetch(`${base}/api/providers/cp-provider/models?model=gpt-cp`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        expectedUpdatedAt: saved.updatedAt,
        cacheProfile: { cacheUsagePaths: ['__proto__/polluted'], unknownField: 1 },
      }),
    });
    assert.equal(invalid.status, 400);

    const cleared = await fetch(`${base}/api/providers/cp-provider/models?model=gpt-cp`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedUpdatedAt: saved.updatedAt, cacheProfile: null }),
    });
    assert.equal(cleared.status, 200);
    const clearedBody = (await cleared.json()) as { ok: boolean; cacheProfile: null };
    assert.equal(clearedBody.ok, true);
    assert.equal(clearedBody.cacheProfile, null);

    const afterClear = await read();
    assert.equal(afterClear.models.find((m) => m.modelId === 'gpt-cp')?.cacheProfile ?? null, null);
  });

  test('不存在的模型预览返回 404', async () => {
    const response = await fetch(`${base}/api/providers/cp-provider/cache-profile/preview?model=missing-model`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 404);
  });
});
