/**
 * server/tests/auth.spec.ts —— A6（HTTP 层无鉴权）+ A7（密钥）回归测试
 * 用**真实的 startServer**（临时 AGENT_DATA_DIR 隔离，端口取空闲端口），断言：
 *   (b) 设了 MAHARNESS_API_TOKEN：无头变更请求 401 / 带头成功 / 只读不受影响 /
 *       未设该变量时保持既有本机免鉴权行为（向后兼容）；
 *   (a) 危险工作区根：POST /api/workspaces 拒绝 C:\（以及家目录、过短路径），
 *       /switch 对「修复前已入库的危险行」同样复检拒绝；
 *   (c) 审批一次性凭据：默认强制下缺凭据 401、错凭据 403、凭据一次性（重放 403）；
 *       local 显式设 0 时兼容旧调用；
 *   A6-3：通配 allow 策略需显式确认；
 *   A7：keyBroken 暴露、拒绝静默重建密钥、icacls 失败不抛。
 * Host 头这类 fetch 不便伪造的请求走 node:http 裸请求。
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';

// <web-agent>/server/tests/auth.spec.ts → <web-agent>（AGENT_ROOT 必须是仓库根，否则内核找不到 core/ 插件）
const webAgentRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// ---- 临时环境：临时数据目录和空闲端口隔离 HTTP 服务 ----
const tmp = mkdtempSync(join(tmpdir(), 'mh-auth-'));
const dataDir = join(tmp, 'data');
const pluginsDir = join(tmp, 'plugins');
const workspaceDir = join(tmp, 'project', 'demo-app'); // 合法工作区
const workspaceDir2 = join(tmp, 'project', 'other-app'); // 合法工作区（免鉴权回归用）
for (const d of [dataDir, pluginsDir, workspaceDir, workspaceDir2]) mkdirSync(d, { recursive: true });

/** 取一个空闲端口（bind 0 → 记下端口 → 立刻释放给 startServer） */
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((res) => s.listen(0, '127.0.0.1', res));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((res, rej) => s.close((e) => (e ? rej(e) : res())));
  return port;
}

const PORT = await freePort();
process.env.AGENT_ROOT = webAgentRoot;
process.env.PORT = String(PORT);
process.env.AGENT_DATA_DIR = dataDir;
process.env.AGENT_USER_PLUGINS_DIR = pluginsDir;
process.env.SANDBOX_ROOT = workspaceDir;
process.env.MAHARNESS_SECRET_KEY_ACL = '0'; // 单测不碰真实 ACL（icacls 只在真实数据目录跑）
process.env.MAHARNESS_API_TOKEN = 'unit-test-token';
process.env.AGENT_ALLOW_PRIVATE_URLS = '1'; // SSE 配额测试经 HTTP 注册 127.0.0.1 假 Provider

// 动态 import：以上环境变量必须先于模块加载生效（与 scripts/selftest.ts 同一手法）
const { startServer, MUTATION_TOKEN_HEADER, requiredApiToken, readonlyApiToken, readonlyTenant, createApiTokenGuard } = await import(
  '../index'
);
const { buildReadinessSnapshot, buildStorageSnapshot, readStorageSnapshot } = await import('../routes/index');
const { SseConnectionLimiter } = await import('../routes/shared');
const { Store, hasEncryptedProviderKeys } = await import('../db');
const { resolveSecretKey, encryptSecret, isEncrypted, hardenSecretKeyPath } = await import('../secrets');
const { ApprovalTokenRegistry } = await import('../routes/approvals');
const { assessWorkspaceRoot } = await import('../routes/workspaces');
const { isBlanketAllow } = await import('../routes/rules');
const { CredentialFailureLimiter, decideCredentialAuthorization } = await import('../security-policy');

const base = `http://127.0.0.1:${PORT}`;

/** 规则策略 PUT 需携带读取到的文件版本（乐观锁），先 GET 拿最新 revision */
async function currentPolicyRevision(): Promise<string> {
  const view = (await (await fetch(`${base}/api/rules`)).json()) as { policyRevisions: { global: string } };
  return view.policyRevisions.global;
}
const TOKEN = 'unit-test-token';
const TOKEN_HDR = { 'Content-Type': 'application/json', [MUTATION_TOKEN_HEADER]: TOKEN };
let started: Awaited<ReturnType<typeof startServer>> | undefined;

const post = (path: string, body: unknown, headers: Record<string, string> = TOKEN_HDR) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });

/** 取响应 JSON 并标注类型：undici 的 `Response.json()` 返回 `unknown`，
 *  直接点属性会报 TS2571/TS18046（strict 下不给 unknown 开口子）。 */
const jsonOf = async <T = Record<string, unknown>>(res: Response): Promise<T> => (await res.json()) as T;

/** 裸 HTTP 请求：用于伪造 Host / Origin 头（fetch 对 Host 的处理不可靠） */
function rawRequest(opts: { method: string; path: string; headers?: Record<string, string> }): Promise<number> {
  return new Promise((res, rej) => {
    const req = httpRequest({ host: '127.0.0.1', port: PORT, ...opts }, (r) => {
      r.resume(); // 丢掉响应体，只关心状态码
      r.on('end', () => res(r.statusCode ?? 0));
    });
    req.on('error', rej);
    req.end();
  });
}

before(async () => {
  started = await startServer();
});

after(async () => {
  await started?.close();
  delete process.env.MAHARNESS_API_TOKEN;
  delete process.env.MAHARNESS_APPROVAL_TOKEN;
  delete process.env.MAHARNESS_ALLOW_BLANKET_ALLOW;
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* 句柄迟释放 */
  }
});

describe('管理接口角色授权', () => {
  test('成员可清理本租户缓存，但不能清理其他租户', async () => {
    const { store, kernel } = started!;
    const tenantId = 'cache-member';
    store.createTenant(tenantId, '缓存测试租户');
    const member = store.createApiToken({ tenantId, role: 'member' });
    const readonly = store.createApiToken({ tenantId, role: 'readonly' });
    const cache = kernel.cache;
    cache.l2Set('auth-cache-member', 'member', undefined, tenantId);
    cache.l2Set('auth-cache-default', 'default', undefined, 'default');
    const clear = (token: string) =>
      post('/api/cache/clear', { tenantId: 'default', scope: 'l2' }, { ...TOKEN_HDR, [MUTATION_TOKEN_HEADER]: token });
    const denied = await clear(readonly.token);
    assert.equal(denied.status, 403);
    await denied.arrayBuffer();
    assert.equal(cache.l2Get('auth-cache-member').hit, true);
    const result = await clear(member.token);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ok: true, tenantId, scope: 'l2', removed: { l1: 0, l2: 1 } });
    assert.equal(cache.l2Get('auth-cache-member').hit, false);
    assert.equal(cache.l2Get('auth-cache-default').hit, true);
  });
  test('注册凭据在大小写路由和全局管理接口中始终保留角色', async () => {
    const checks = [
      ['GET', '/api/tenants'],
      ['GET', '/API/Tenants'],
      ['HEAD', '/api/Tenants/'],
      ['POST', '/api/Tenants'],
      ['PATCH', '/api/Tenants/default'],
      ['GET', '/api/Tokens'],
      ['GET', '/api/Maintenance/db'],
      ['POST', '/api/Maintenance/db/backup'],
      ['DELETE', '/api/Cache/hints'],
      ['GET', '/api/Security/Audit'],
      ['POST', '/api/Providers'],
      ['PATCH', '/api/Config'],
      ['PUT', '/api/Rules/policy'],
    ];
    for (const role of ['member', 'readonly'] as const) {
      const { token } = started!.store.createApiToken({ tenantId: 'default', role });
      for (const [method, path] of checks) {
        const response = await fetch(base + path, { method, headers: { [MUTATION_TOKEN_HEADER]: token } });
        assert.equal(response.status, 403, `${role} ${method} ${path}`);
        await response.arrayBuffer();
      }
      const response = await fetch(`${base}/api/sessions`, { headers: { [MUTATION_TOKEN_HEADER]: token } });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    }
    const response = await fetch(`${base}/API/Tenants`, { headers: { [MUTATION_TOKEN_HEADER]: TOKEN } });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
  });

  test('本地模式中的环境只读凭据也受管理接口权限限制', async () => {
    const previous = process.env.MAHARNESS_READONLY_TOKEN;
    const previousTenant = process.env.MAHARNESS_READONLY_TENANT;
    process.env.MAHARNESS_READONLY_TOKEN = 'local-viewer-token';
    process.env.MAHARNESS_READONLY_TENANT = 'default';
    try {
      for (const path of ['/api/Tenants', '/api/Maintenance/db', '/api/Security/Audit']) {
        const response = await fetch(base + path, { headers: { [MUTATION_TOKEN_HEADER]: process.env.MAHARNESS_READONLY_TOKEN! } });
        assert.equal(response.status, 403, path);
        await response.arrayBuffer();
      }
    } finally {
      if (previous === undefined) delete process.env.MAHARNESS_READONLY_TOKEN;
      else process.env.MAHARNESS_READONLY_TOKEN = previous;
      if (previousTenant === undefined) delete process.env.MAHARNESS_READONLY_TENANT;
      else process.env.MAHARNESS_READONLY_TENANT = previousTenant;
    }
  });

  test('未配置环境凭据时仍校验显式提供的注册凭据和租户作用域', async () => {
    const previous = process.env.MAHARNESS_API_TOKEN;
    const tenant = 'role-scope';
    started!.store.createTenant(tenant, '角色作用域');
    const { token } = started!.store.createApiToken({ tenantId: tenant, role: 'member' });
    delete process.env.MAHARNESS_API_TOKEN;
    try {
      const response = await fetch(`${base}/api/Tenants`, { headers: { [MUTATION_TOKEN_HEADER]: token } });
      assert.equal(response.status, 403);
      await response.arrayBuffer();
      const denied = await fetch(`${base}/api/sessions`, {
        headers: { [MUTATION_TOKEN_HEADER]: token, 'x-maharness-tenant': 'default' },
      });
      assert.equal(denied.status, 403);
      await denied.arrayBuffer();
      const allowed = await fetch(`${base}/api/sessions`, { headers: { [MUTATION_TOKEN_HEADER]: token } });
      assert.equal(allowed.status, 200);
      await allowed.arrayBuffer();
    } finally {
      if (previous === undefined) delete process.env.MAHARNESS_API_TOKEN;
      else process.env.MAHARNESS_API_TOKEN = previous;
    }
  });
});

describe('A6-b 变更类端点的可选 token 门', () => {
  test('事项接口的创建、更新和执行沿用凭据门', async () => {
    const missing = await fetch(`${base}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '鉴权检查' }),
    });
    assert.equal(missing.status, 401);
    const created = await fetch(`${base}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [MUTATION_TOKEN_HEADER]: 'unit-test-token' },
      body: JSON.stringify({ title: '鉴权检查' }),
    });
    assert.equal(created.status, 201);
    const { item } = (await created.json()) as { item: { id: string; revision: number } };
    for (const [path, method] of [
      [`/api/items/${item.id}`, 'PATCH'],
      [`/api/items/${item.id}/execute`, 'POST'],
    ]) {
      const rejected = await fetch(base + path, {
        method,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'unauthorized' },
        body: JSON.stringify({ revision: item.revision }),
      });
      assert.equal(rejected.status, 401);
    }
    assert.equal((await fetch(`${base}/api/items/${item.id}`)).status, 200);
  });

  test('API 错误使用版本化稳定外壳并保留既有文案', async () => {
    const missing = await fetch(`${base}/api/workspaces/not-found`);
    const missingBody = await jsonOf<{ schemaVersion: number; ok: boolean; code: string; error: string }>(missing);
    assert.equal(missing.status, 404);
    assert.equal(missingBody.schemaVersion, 1);
    assert.equal(missingBody.ok, false);
    assert.equal(missingBody.code, 'not_found');
    assert.match(missingBody.error, /工作区不存在|不存在/);

    const unknown = await fetch(`${base}/api/does-not-exist`);
    const unknownBody = await jsonOf<{ schemaVersion: number; ok: boolean; code: string; error: string }>(unknown);
    assert.equal(unknown.status, 404);
    assert.deepEqual(
      { schemaVersion: unknownBody.schemaVersion, ok: unknownBody.ok, code: unknownBody.code },
      { schemaVersion: 1, ok: false, code: 'not_found' },
    );
  });

  test('健康、就绪与存储端点返回稳定的非泄密契约', async () => {
    const ready = await fetch(`${base}/api/ready`);
    assert.ok([200, 503].includes(ready.status));
    const readyBody = await jsonOf<{ schemaVersion: number; ok: boolean; checks: { providers: boolean } }>(ready);
    assert.equal(readyBody.schemaVersion, 1);
    assert.equal(typeof readyBody.ok, 'boolean');
    assert.equal(typeof readyBody.checks.providers, 'boolean');

    const storage = await fetch(`${base}/api/storage`);
    assert.equal(storage.status, 200);
    const storageBody = await jsonOf<{
      schemaVersion: number;
      ok: boolean;
      status: string;
      totalBytes: number | null;
      freeBytes: number | null;
      freePercent: number | null;
      thresholds: { warningFreePercent: number; criticalFreePercent: number };
      secret?: string;
    }>(storage);
    assert.equal(storageBody.schemaVersion, 1);
    assert.equal(typeof storageBody.ok, 'boolean');
    assert.ok(['ok', 'warning', 'critical', 'unknown'].includes(storageBody.status));
    assert.ok(storageBody.totalBytes === null || typeof storageBody.totalBytes === 'number');
    assert.ok(storageBody.freeBytes === null || typeof storageBody.freeBytes === 'number');
    assert.ok(storageBody.freePercent === null || typeof storageBody.freePercent === 'number');
    assert.deepEqual(storageBody.thresholds, { warningFreePercent: 10, criticalFreePercent: 5 });
    assert.equal('secret' in storageBody, false);
    assert.equal(JSON.stringify(storageBody).includes(TOKEN), false);
  });

  test('就绪与存储故障输入会 fail closed', () => {
    assert.equal(buildReadinessSnapshot({ providerCount: 0, pluginErrors: 0, database: true }).ok, false);
    assert.equal(buildReadinessSnapshot({ providerCount: 1, pluginErrors: 1, database: true }).ok, false);
    assert.equal(buildReadinessSnapshot({ providerCount: 1, pluginErrors: 0, database: false }).ok, false);
    assert.equal(buildReadinessSnapshot({ providerCount: 1, pluginErrors: 0, database: true, storage: false }).ok, false);
    assert.deepEqual(readStorageSnapshot('D:/path-that-does-not-exist-maharness'), {
      schemaVersion: 1,
      ok: false,
      status: 'unknown',
      totalBytes: null,
      freeBytes: null,
      freePercent: null,
      thresholds: { warningFreePercent: 10, criticalFreePercent: 5 },
    });
    assert.equal(buildStorageSnapshot(100, 50).status, 'ok');
    assert.equal(buildStorageSnapshot(100, 10).status, 'warning');
    assert.equal(buildStorageSnapshot(100, 5).status, 'critical');
    assert.equal(buildStorageSnapshot(100, 5).ok, false);
    assert.equal(buildStorageSnapshot(100, -1).status, 'unknown');
  });

  test('HTTP token 与审批凭据共用授权决策：关闭、缺失、错误和正确凭据', () => {
    assert.deepEqual(decideCredentialAuthorization({ enabled: false, supplied: false, valid: false }), { allowed: true });
    assert.deepEqual(decideCredentialAuthorization({ enabled: true, supplied: false, valid: false }), {
      allowed: false,
      reason: 'required',
    });
    assert.deepEqual(decideCredentialAuthorization({ enabled: true, supplied: true, valid: false }), { allowed: false, reason: 'invalid' });
    assert.deepEqual(decideCredentialAuthorization({ enabled: true, supplied: true, valid: true }), { allowed: true });
  });

  test('设置 MAHARNESS_API_TOKEN 后：无头 POST 得 401，带头 POST 成功', async () => {
    const noHeader = await post('/api/workspaces', { path: workspaceDir }, { 'Content-Type': 'application/json' });
    assert.equal(noHeader.status, 401, '变更类请求缺 token 必须 401');
    assert.match(String((await jsonOf(noHeader)).error ?? ''), /未授权/, '错误信息为中文口径');

    const withHeader = await post('/api/workspaces', { path: workspaceDir });
    assert.equal(withHeader.status, 200, '带正确 token 的变更请求应成功');
    assert.equal((await jsonOf<{ path: string }>(withHeader)).path, workspaceDir);

    const wrong = await post('/api/workspaces', { path: workspaceDir }, { ...TOKEN_HDR, [MUTATION_TOKEN_HEADER]: 'wrong' });
    assert.equal(wrong.status, 401, 'token 不匹配仍须 401');
  });

  test('PUT/PATCH/DELETE 同受门管辖；GET 只读不受影响', async () => {
    const put = await fetch(`${base}/api/rules/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rules: [] }),
    });
    assert.equal(put.status, 401, 'PUT 是变更类');
    const del = await fetch(`${base}/api/workspaces/nope`, { method: 'DELETE' });
    assert.equal(del.status, 401, 'DELETE 是变更类');
    assert.equal((await fetch(`${base}/api/workspaces`)).status, 200, 'GET 只读放行（不破坏页面/SSE）');
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
  });

  test('未设置该环境变量时回到本机免鉴权（既有使用方式不变）', async () => {
    delete process.env.MAHARNESS_API_TOKEN;
    assert.equal(requiredApiToken(), '');
    const r = await post('/api/workspaces', { path: workspaceDir2 }, { 'Content-Type': 'application/json' });
    assert.equal(r.status, 200, '门关闭时变更请求应照常放行');
    process.env.MAHARNESS_API_TOKEN = TOKEN;
    // 逐请求读 env：设回去即刻恢复（与 .env 热更新同一心智模型）
    assert.equal((await post('/api/workspaces', { path: workspaceDir2 }, { 'Content-Type': 'application/json' })).status, 401);
  });

  test('门是可复用中间件：未启用透传 / 启用后缺头 401 / 只读透传', async () => {
    const guard = createApiTokenGuard();
    const call = (method: string, headers: Record<string, string>) =>
      new Promise<{ next: boolean; status: number }>((done) => {
        let next = false;
        let status = 0;
        const res = {
          status: (c: number) => {
            status = c;
            return { json: () => done({ next, status }) };
          },
        };
        guard({ method, headers } as never, res as never, () => {
          next = true;
          done({ next, status });
        });
      });
    delete process.env.MAHARNESS_API_TOKEN;
    assert.equal((await call('POST', {})).next, true, '未启用：透传');
    process.env.MAHARNESS_API_TOKEN = TOKEN;
    assert.equal((await call('POST', {})).status, 401, '启用且缺头：401');
    assert.equal((await call('GET', {})).next, true, '只读方法：透传');
    assert.equal((await call('POST', { [MUTATION_TOKEN_HEADER]: TOKEN })).next, true, '带头：透传');
  });

  test('readonly token 只能读，admin token 可变更；trusted 模式全部 API 受门', async () => {
    const previousAdmin = process.env.MAHARNESS_API_TOKEN;
    const previousViewer = process.env.MAHARNESS_READONLY_TOKEN;
    const previousTenant = process.env.MAHARNESS_READONLY_TENANT;
    process.env.MAHARNESS_API_TOKEN = 'admin-token';
    process.env.MAHARNESS_READONLY_TOKEN = 'viewer-token';
    process.env.MAHARNESS_READONLY_TENANT = 'tenant-a';
    try {
      assert.equal(readonlyApiToken(), 'viewer-token');
      assert.equal(readonlyTenant(), 'tenant-a');
      const guard = createApiTokenGuard(undefined, undefined, undefined, {
        mode: 'trusted',
        bindHost: '127.0.0.1',
        authRequired: true,
        approvalEnforced: false,
      } as never);
      const call = (method: string, token?: string, tenantId?: string) =>
        new Promise<{ next: boolean; status: number }>((done) => {
          let next = false;
          let status = 0;
          const res = {
            status: (code: number) => {
              status = code;
              return { json: () => done({ next, status }) };
            },
          };
          guard({ method, tenantId, headers: token ? { [MUTATION_TOKEN_HEADER]: token } : {} } as never, res as never, () => {
            next = true;
            done({ next, status });
          });
        });
      assert.equal((await call('GET', 'viewer-token', 'tenant-a')).next, true);
      assert.equal((await call('GET', 'viewer-token', 'tenant-b')).status, 403);
      assert.equal((await call('GET', 'viewer-token')).status, 403);
      assert.equal((await call('GET', 'admin-token', 'tenant-b')).next, true);
      assert.equal((await call('POST', 'viewer-token')).status, 401);
      assert.equal((await call('POST', 'admin-token')).next, true);
      assert.equal((await call('GET')).status, 401);
    } finally {
      if (previousAdmin === undefined) delete process.env.MAHARNESS_API_TOKEN;
      else process.env.MAHARNESS_API_TOKEN = previousAdmin;
      if (previousViewer === undefined) delete process.env.MAHARNESS_READONLY_TOKEN;
      else process.env.MAHARNESS_READONLY_TOKEN = previousViewer;
      if (previousTenant === undefined) delete process.env.MAHARNESS_READONLY_TENANT;
      else process.env.MAHARNESS_READONLY_TENANT = previousTenant;
    }
  });

  test('同一中间件逐请求读取 token：轮换后旧 token 立即失效且不回显', async () => {
    const guard = createApiTokenGuard();
    const call = (token: string) =>
      new Promise<{ next: boolean; status: number; body: string }>((done) => {
        let next = false;
        let status = 0;
        let body = '';
        const res = {
          status: (code: number) => {
            status = code;
            return {
              json: (value: unknown) => {
                body = JSON.stringify(value);
                done({ next, status, body });
              },
            };
          },
        };
        guard({ method: 'POST', headers: { [MUTATION_TOKEN_HEADER]: token } } as never, res as never, () => {
          next = true;
          done({ next, status, body });
        });
      });

    const previous = process.env.MAHARNESS_API_TOKEN;
    try {
      process.env.MAHARNESS_API_TOKEN = 'rotation-old-secret';
      assert.equal((await call('rotation-old-secret')).next, true);
      process.env.MAHARNESS_API_TOKEN = 'rotation-new-secret';
      const old = await call('rotation-old-secret');
      assert.equal(old.status, 401);
      assert.equal(old.body.includes('rotation-old-secret'), false);
      assert.equal(old.body.includes('rotation-new-secret'), false);
      assert.equal((await call('rotation-new-secret')).next, true);
    } finally {
      if (previous === undefined) delete process.env.MAHARNESS_API_TOKEN;
      else process.env.MAHARNESS_API_TOKEN = previous;
    }
  });

  test('错误 token 按来源触发临时锁定，锁定期间即使正确 token 也拒绝', async () => {
    const limiter = new CredentialFailureLimiter(3, 60_000, 5_000);
    const guard = createApiTokenGuard(undefined, undefined, limiter);
    const call = (token: string) =>
      new Promise<{ status: number; next: boolean; retryAfter?: string }>((done) => {
        let status = 0;
        let next = false;
        const res = {
          setHeader: (_name: string, value: string) => value,
          status: (code: number) => {
            status = code;
            return { json: () => done({ status, next, retryAfter: status === 429 ? '5' : undefined }) };
          },
        };
        guard(
          {
            method: 'POST',
            headers: { [MUTATION_TOKEN_HEADER]: token },
            socket: { remoteAddress: '192.0.2.44' },
            path: '/api/workspaces',
          } as never,
          res as never,
          () => {
            next = true;
            done({ status, next });
          },
        );
      });

    const previous = process.env.MAHARNESS_API_TOKEN;
    process.env.MAHARNESS_API_TOKEN = TOKEN;
    try {
      assert.equal((await call('wrong-1')).status, 401);
      assert.equal((await call('wrong-2')).status, 401);
      assert.equal((await call('wrong-3')).status, 401);
      const locked = await call(TOKEN);
      assert.equal(locked.status, 429);
      assert.equal(locked.retryAfter, '5');
      assert.equal((await call(TOKEN)).status, 429);
    } finally {
      if (previous === undefined) delete process.env.MAHARNESS_API_TOKEN;
      else process.env.MAHARNESS_API_TOKEN = previous;
    }
  });

  test('授权拒绝写入脱敏审计事件，不包含 token、审批 ID 或请求参数', async () => {
    const events: unknown[] = [];
    const off = started!.kernel.bus.on('security.authorization.denied', (event) => events.push(event.data));
    try {
      await post('/api/workspaces', { path: workspaceDir }, { 'Content-Type': 'application/json' });
      await post(
        '/api/workspaces',
        { path: workspaceDir },
        {
          ...TOKEN_HDR,
          [MUTATION_TOKEN_HEADER]: 'incorrect-api-token',
        },
      );
      process.env.MAHARNESS_APPROVAL_TOKEN = '1';
      await post('/api/approvals/private-approval-id', { approved: true });
      await post('/api/approvals/another-private-id', { approved: true, approvalToken: 'incorrect-approval-token' });
      const text = JSON.stringify(events);
      assert.equal(events.length, 4);
      assert.equal(text.includes(TOKEN), false);
      assert.equal(text.includes('incorrect-api-token'), false);
      assert.equal(text.includes('incorrect-approval-token'), false);
      assert.equal(text.includes('private-approval-id'), false);
      assert.equal(text.includes('another-private-id'), false);
      assert.equal(text.includes(workspaceDir), false);
      assert.match(text, /api-token-required/);
      assert.match(text, /api-token-invalid/);
      assert.match(text, /approval-token-required/);
      assert.match(text, /approval-token-invalid/);
      assert.match(text, /\/api\/approvals\/:id/);
    } finally {
      delete process.env.MAHARNESS_APPROVAL_TOKEN;
      off();
    }
  });

  test('成功的变更授权发布脱敏审计事件', async () => {
    const grants: unknown[] = [];
    const off = started!.kernel.bus.on('security.authorization.granted', (event) => grants.push(event.data));
    try {
      const response = await fetch(`${base}/api/rules/policy`, {
        method: 'PUT',
        headers: TOKEN_HDR,
        body: JSON.stringify({ scope: 'global', rules: [], revision: await currentPolicyRevision() }),
      });
      assert.equal(response.status, 200);
      assert.equal(grants.length, 1);
      const text = JSON.stringify(grants);
      assert.match(text, /api-token/);
      assert.match(text, /http:put/);
      assert.match(text, /\/api\/policy/);
      assert.equal(text.includes(TOKEN), false);
      const persisted = await fetch(`${base}/api/security/audit?limit=1`);
      assert.equal(persisted.status, 200);
      const audit = (await persisted.json()) as { events: { outcome: string; subject: string; capability: string }[] };
      assert.equal(audit.events.length, 1);
      assert.equal(audit.events[0]?.outcome, 'granted');
      assert.equal(audit.events[0]?.subject, 'api-token');
      assert.equal(audit.events[0]?.capability, 'http:put');
    } finally {
      off();
    }
  });

  test('SSE 连接关闭时只清理一次，并持久化连接生命周期事件', async () => {
    const clientCount = (): number => started!.tracker.size;
    const beforeCount = started!.store.listAuthorizationAudit(500).length;
    const response = await fetch(`${base}/api/events`);
    assert.equal(response.status, 200);
    assert.equal(clientCount(), 1);
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    for (let i = 0; i < 50 && clientCount() !== 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(clientCount(), 0);
    const events = started!.store.listAuthorizationAudit(500).slice(0, beforeCount + 3);
    const lifecycle = events.filter((event) => event.object === '/api/events');
    assert.equal(lifecycle.filter((event) => event.outcome === 'connected').length, 1);
    assert.equal(lifecycle.filter((event) => event.outcome === 'disconnected').length, 1);
    assert.ok(lifecycle.every((event) => event.subject === 'local-client' && event.capability === 'sse:events'));
  });

  test('SSE 空闲心跳跨过一个周期后仍可读，关闭后释放连接资源', async () => {
    const response = await fetch(`${base}/api/events`);
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const initial = await reader.read();
      assert.equal(initial.done, false);
      assert.match(Buffer.from(initial.value ?? []).toString('utf8'), /retry: 15000/);

      const heartbeat = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('SSE 心跳在 20 秒内未送达')), 20_000);
        }),
      ]);
      assert.equal(heartbeat.done, false);
      assert.match(Buffer.from(heartbeat.value ?? []).toString('utf8'), /: ping/);
    } finally {
      if (timeout) clearTimeout(timeout);
      await reader.cancel().catch(() => undefined);
    }

    for (let i = 0; i < 50 && started!.tracker.size !== 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(started!.tracker.size, 0, '长连接关闭后客户端跟踪器必须回到零');
  });

  test('SSE 连接配额可释放，超限连接必须等待自动重连', () => {
    const limiter = new SseConnectionLimiter(2);
    const first = {};
    const second = {};
    const third = {};
    assert.equal(limiter.tryAcquire(first), true);
    assert.equal(limiter.tryAcquire(second), true);
    assert.equal(limiter.tryAcquire(third), false);
    assert.equal(limiter.size, 2);
    limiter.release(first);
    assert.equal(limiter.tryAcquire(third), true);
    limiter.release(second);
    limiter.release(third);
    limiter.release(third);
    assert.equal(limiter.size, 0);
  });

  test('全局事件流与聊天流共用进程级 SSE 配额，并在断开后释放', async () => {
    const streams: { response: Response; reader: ReadableStreamDefaultReader<Uint8Array> }[] = [];
    // 聊天入口在 Provider 检查之后才到达 SSE 配额门；经 HTTP 路由注册一条假
    // Provider（POST 才会触发 refreshChatProviders 热注入，直接写库不生效）。
    // 配额测试的 run 拿不到 429 就不会真正请求模型。
    const providerReg = await post('/api/providers', {
      label: 'Auth Spec Quota',
      baseUrl: 'http://127.0.0.1:9/unreachable',
      apiKey: 'spec-quota',
      model: 'quota-model',
      protocol: 'openai',
    });
    assert.equal(providerReg.status, 200, 'SSE 配额测试的前置 Provider 注册必须成功');
    try {
      for (let i = 0; i < 8; i++) {
        const response = await fetch(`${base}/api/events`);
        assert.equal(response.status, 200);
        const reader = response.body!.getReader();
        await reader.read();
        streams.push({ response, reader });
      }
      const sessionResponse = await post('/api/sessions', { title: 'SSE quota' });
      assert.equal(sessionResponse.status, 200);
      const session = await jsonOf<{ id: string }>(sessionResponse);
      const rejected = await post(`/api/sessions/${session.id}/chat`, { message: 'quota probe' });
      assert.equal(rejected.status, 429);
      assert.equal(rejected.headers.get('retry-after'), '15');
    } finally {
      await Promise.all(streams.map(({ reader }) => reader.cancel().catch(() => undefined)));
      started!.store.deleteProvider('auth-spec-quota-provider');
    }
    const sessionResponse = await post('/api/sessions', { title: 'SSE quota release' });
    assert.equal(sessionResponse.status, 200);
    const session = await jsonOf<{ id: string }>(sessionResponse);
    const released = await post(`/api/sessions/${session.id}/chat`, { message: 'release probe' });
    assert.notEqual(released.status, 429);
    await released.body?.cancel().catch(() => undefined);
  });

  test('Host/Origin 白名单仍在（token 门不替代 DNS rebinding 防护）', async () => {
    assert.equal(await rawRequest({ method: 'GET', path: '/api/workspaces', headers: { Host: `evil.example:${PORT}` } }), 403);
    assert.equal(await rawRequest({ method: 'GET', path: '/api/workspaces', headers: { Origin: 'http://evil.example' } }), 403);
    assert.equal(await rawRequest({ method: 'GET', path: '/api/workspaces' }), 200, '无 Origin（同机非浏览器工具）仍放行');
  });

  test('插件 API 挂载点（/api/plugins/*）同样受门管辖', async () => {
    // 注册顺序上插件 API 在 registerRoutes 之后，门在其之前 → 变更类必须带头
    const noHeader = await fetch(`${base}/api/plugins/todo/board/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'auth-spec-不该落库' }),
    });
    assert.equal(noHeader.status, 401, '插件 API 的写路径也是变更类端点');
    const withHeader = await fetch(`${base}/api/plugins/todo/board/cards`, {
      method: 'POST',
      headers: TOKEN_HDR,
      body: JSON.stringify({ title: 'auth-spec-看板卡片' }),
    });
    assert.equal(withHeader.status, 200, '带头后插件路由照常工作');
    const created = (await withHeader.json()) as { card?: { id: string } };
    if (created.card?.id) {
      await fetch(`${base}/api/plugins/todo/board/cards/${created.card.id}`, { method: 'DELETE', headers: TOKEN_HDR });
    }
  });
});

describe('A6-a 危险工作区根', () => {
  test('POST /api/workspaces 拒绝 C:\\（盘符根），中文理由', async () => {
    // 平台无关的文件系统根：任何平台上 parse(abs).root 都指向真根（Windows 上是盘符根）。
    const r = await post('/api/workspaces', { path: parse(tmp).root });
    assert.equal(r.status, 400, '文件系统根必须被拒绝');
    const b = await jsonOf<{ rule?: string; error?: string }>(r);
    assert.equal(b.rule, 'fs-root');
    assert.match(String(b.error), /拒绝/);
    assert.match(String(b.error), /文件系统根/);
  });

  test('判定函数：家目录/其祖先/过短路径拒；普通项目目录与本项目根放行', () => {
    assert.equal(assessWorkspaceRoot(homedir()).rule, 'home');
    assert.equal(assessWorkspaceRoot(join(homedir(), '..')).rule, 'home-ancestor');
    assert.equal(assessWorkspaceRoot(join(parse(tmp).root, 'a')).rule, 'too-shallow');
    assert.equal(assessWorkspaceRoot(join(parse(tmp).root, 'Work', 'a')).ok, true);
    assert.equal(assessWorkspaceRoot('/').rule, 'fs-root');
    assert.equal(assessWorkspaceRoot(join(tmp, 'project', 'demo-app')).ok, true);
    assert.equal(assessWorkspaceRoot(webAgentRoot).ok, true, '不误伤现有部署（项目根可作工作区）');
    if (process.env.LOCALAPPDATA) {
      assert.equal(assessWorkspaceRoot(join(process.env.LOCALAPPDATA, 'SomeApp')).rule, 'system-dir', 'LocalAppData 子目录必须拒绝');
      assert.equal(assessWorkspaceRoot(join(process.env.LOCALAPPDATA, '..')).rule, 'system-dir', 'AppData 层必须拒绝');
    }
  });

  test('POST 家目录 → 400 且理由明确', async () => {
    const b = await jsonOf<{ rule?: string; error?: string }>(await post('/api/workspaces', { path: homedir() }));
    assert.equal(b.rule, 'home');
    assert.match(String(b.error), /家目录/);
  });

  test('/switch 对已入库的危险行复检拒绝（兜住修复前登记的路径）', async () => {
    const legacy = parse(tmp).root;
    const row = started!.store.addWorkspace(legacy); // 直接写库，模拟修复前已登记
    const r = await post('/api/workspaces/switch', { path: legacy });
    assert.equal(r.status, 400);
    const b = await jsonOf<{ rule?: string }>(r);
    assert.equal(b.rule, 'fs-root');
    // 列表里如实标出危险项，前端可禁用切换并提示删除
    const list = await jsonOf<{ id: string; path: string; dangerous?: boolean }[]>(await fetch(`${base}/api/workspaces`));
    assert.equal(list.find((w) => w.path === legacy)?.dangerous, true);
    assert.equal(started!.store.removeWorkspace(row.id), true);
  });

  test('文件入口对修复前入库的危险会话复检拒绝（?session= 不能绕过）', async () => {
    const legacy = started!.store.createSession('', '', 'default', parse(tmp).root); // 模拟修复前已入库
    const denied = await fetch(`${base}/api/files?session=${legacy.id}`);
    assert.equal(denied.status, 400, '危险会话工作区必须被文件入口拒绝');
    const body = await jsonOf<{ error?: string }>(denied);
    assert.match(String(body.error), /拒绝/);
    // 合法会话仍可正常列目录，确认复检没有误伤
    const safe = started!.store.createSession('', '', 'default', workspaceDir);
    const allowed = await fetch(`${base}/api/files?session=${safe.id}`);
    assert.equal(allowed.status, 200);
  });

  test('POST /api/sessions 持久化 workspaceId；文件入口优先按身份解析（旧路径失效仍可用）', async () => {
    const project = await jsonOf<{ id: string; path: string }>(await post('/api/workspaces', { path: workspaceDir }));
    const created = await jsonOf<{ id: string; workspaceId?: string; workspace?: string }>(
      await post('/api/sessions', { model: '', provider: '', workspaceId: project.id }),
    );
    assert.equal(created.workspaceId, project.id, '新会话必须记录稳定项目身份');
    assert.equal(created.workspace, workspaceDir, '兼容列仍写绝对路径');
    // 直接造一个“路径已失效、身份仍正确”的会话：文件入口应跟随 id，而不是旧的 workspace 字符串。
    const stale = started!.store.createSession('', '', 'default', join(tmp, 'moved-away'), project.id);
    const files = await fetch(`${base}/api/files?session=${stale.id}`);
    assert.equal(files.status, 200, 'workspaceId 可解析时不应被失效旧路径拖死');

    const skills = await fetch(`${base}/api/skills?workspaceId=${project.id}`);
    assert.equal(skills.status, 200, '合法 workspaceId 可读取项目技能目录');
    const missingProject = await fetch(`${base}/api/skills?workspaceId=not-a-project`);
    assert.equal(missingProject.status, 404, '未知 workspaceId 必须明确 404');
  });

  test('GET /api/sessions?limit/offset 分页且单条可按 id 取回', async () => {
    const created = [] as string[];
    for (let i = 0; i < 3; i++) {
      const response = await post('/api/sessions', { title: `分页会话 ${i}` });
      assert.equal(response.status, 200);
      created.push((await jsonOf<{ id: string }>(response)).id);
    }
    const first = await fetch(`${base}/api/sessions?limit=2&offset=0`);
    assert.equal(first.status, 200, await first.clone().text());
    const page = await jsonOf<{ id: string }[]>(first);
    assert.equal(page.length, 2);
    const second = await fetch(`${base}/api/sessions?limit=2&offset=2`);
    const page2 = await jsonOf<{ id: string }[]>(second);
    assert.equal(
      page2.some((row) => page.some((prev) => prev.id === row.id)),
      false,
      '两页不应重复',
    );

    const one = await fetch(`${base}/api/sessions/${created[0]}`);
    assert.equal(one.status, 200);
    assert.equal((await jsonOf<{ id: string }>(one)).id, created[0]);
  });

  test('GET /api/sessions?cursor 稳定游标分页并返回真实 total', async () => {
    const projectDir = join(tmp, 'project', `cursor-${Date.now()}`);
    mkdirSync(projectDir, { recursive: true });
    const project = await jsonOf<{ id: string }>(await post('/api/workspaces', { path: projectDir }));
    for (let i = 0; i < 3; i++) {
      const response = await post('/api/sessions', { title: `游标分页 ${i}`, workspaceId: project.id });
      assert.equal(response.status, 200);
    }
    const first = await fetch(`${base}/api/sessions?limit=2&cursor=&workspaceId=${project.id}`);
    assert.equal(first.status, 200, await first.clone().text());
    const page1 = await jsonOf<{ sessions: { id: string }[]; total?: number; nextCursor?: string | null; hasMore: boolean }>(first);
    assert.equal(page1.sessions.length, 2);
    assert.equal(page1.total, 3, '首屏应返回真实总数');
    assert.equal(page1.hasMore, true);
    assert.ok(page1.nextCursor);

    const second = await fetch(`${base}/api/sessions?limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}&workspaceId=${project.id}`);
    const page2 = await jsonOf<{ sessions: { id: string }[]; total?: number; nextCursor?: string | null; hasMore: boolean }>(second);
    assert.equal(page2.sessions.length, 1);
    assert.equal(page2.total, undefined, '后续页不应重复 COUNT');
    assert.equal(page2.hasMore, false);
    assert.equal(page2.nextCursor, null);
    assert.equal(
      page2.sessions.some((row) => page1.sessions.some((prev) => prev.id === row.id)),
      false,
      '游标页不得重复',
    );

    const invalid = await fetch(`${base}/api/sessions?limit=2&cursor=not-a-cursor`);
    assert.equal(invalid.status, 400);
    const mixed = await fetch(`${base}/api/sessions?limit=2&cursor=&offset=0`);
    assert.equal(mixed.status, 400, 'cursor 与 offset 互斥');
  });

  test('GET /api/sessions/search 搜索标题与可见消息，短词返回 400', async () => {
    const projectDir = join(tmp, 'project', `search-${Date.now()}`);
    mkdirSync(projectDir, { recursive: true });
    const project = await jsonOf<{ id: string }>(await post('/api/workspaces', { path: projectDir }));
    const created = await jsonOf<{ id: string }>(await post('/api/sessions', { title: '检索目标会话', workspaceId: project.id }));
    started!.store.addMessage({ sessionId: created.id, role: 'user', content: '这里讨论分页方案' });

    const byMessage = await fetch(`${base}/api/sessions/search?q=${encodeURIComponent('分页')}`);
    assert.equal(byMessage.status, 200, await byMessage.clone().text());
    const body = await jsonOf<{ results: { sessionId: string; session: { id: string } }[] }>(byMessage);
    assert.ok(body.results.some((hit) => hit.sessionId === created.id && hit.session.id === created.id));

    const byWorkspace = await fetch(`${base}/api/sessions/search?q=${encodeURIComponent('检索目标')}&workspaceId=${project.id}`);
    const scoped = await jsonOf<{ results: { sessionId: string }[] }>(byWorkspace);
    assert.ok(
      scoped.results.every((hit) => hit.sessionId === created.id),
      '工作区过滤不得串项目',
    );

    started!.store.updateSession(created.id, { archived: 1 });
    const hidden = await jsonOf<{ results: { sessionId: string }[] }>(
      await fetch(`${base}/api/sessions/search?q=${encodeURIComponent('分页')}`),
    );
    assert.equal(
      hidden.results.some((hit) => hit.sessionId === created.id),
      false,
      '归档会话默认不返回',
    );
    const archived = await jsonOf<{ results: { sessionId: string }[] }>(
      await fetch(`${base}/api/sessions/search?q=${encodeURIComponent('分页')}&includeArchived=1`),
    );
    assert.ok(
      archived.results.some((hit) => hit.sessionId === created.id),
      '显式包含归档后应返回',
    );

    const short = await fetch(`${base}/api/sessions/search?q=${encodeURIComponent('项')}`);
    assert.equal(short.status, 400, '单字搜索必须拒绝');
  });

  test('GET /api/sessions 按 workspaceId 过滤，分页不会串项目', async () => {
    const project = await jsonOf<{ id: string }>(await post('/api/workspaces', { path: workspaceDir }));
    const created = [] as string[];
    for (let i = 0; i < 3; i++) {
      const response = await post('/api/sessions', { title: `项目分页 ${i}`, workspaceId: project.id });
      assert.equal(response.status, 200);
      created.push((await jsonOf<{ id: string }>(response)).id);
    }
    const scoped = await fetch(`${base}/api/sessions?limit=2&offset=0&workspaceId=${project.id}`);
    assert.equal(scoped.status, 200);
    const page = await jsonOf<{ id: string; workspaceId?: string }[]>(scoped);
    assert.equal(page.length, 2);
    assert.ok(
      page.every((row) => row.workspaceId === project.id),
      '分页结果不得混入其他工作区',
    );
    assert.ok(
      page.some((row) => created.includes(row.id)),
      '本工作区的新会话必须出现',
    );

    const allScoped = await fetch(`${base}/api/sessions?workspaceId=${project.id}`);
    const all = await jsonOf<{ id: string; workspaceId?: string }[]>(allScoped);
    assert.ok(all.length >= 3);
    assert.ok(
      all.every((row) => row.workspaceId === project.id),
      '无 limit 的项目过滤也必须生效',
    );
  });

  test('团队租户的技能列表使用与 Agent 相同的 .tenants 工作区', async () => {
    const tenantId = 'skills-tenant';
    if (!started!.store.hasTenant(tenantId)) started!.store.createTenant(tenantId, '技能租户');
    const dir = join(tmp, 'project', 'team-skills');
    const project = started!.store.addWorkspace(dir, '团队技能项目');
    const skillDir = join(dir, '.tenants', tenantId, '.maharness', 'skills', 'tenant-only');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: tenant-only\ndescription: 团队租户技能\n---\n', 'utf8');

    const tenantResponse = await fetch(`${base}/api/skills?workspaceId=${project.id}`, {
      headers: { 'x-maharness-tenant': tenantId },
    });
    assert.equal(tenantResponse.status, 200);
    const tenantBody = await jsonOf<{ installed: { name: string }[] }>(tenantResponse);
    assert.ok(
      tenantBody.installed.some((skill) => skill.name === 'tenant-only'),
      '租户 UI 应看到 Agent 同目录技能',
    );

    const defaultResponse = await fetch(`${base}/api/skills?workspaceId=${project.id}`);
    const defaultBody = await jsonOf<{ installed: { name: string }[] }>(defaultResponse);
    assert.ok(!defaultBody.installed.some((skill) => skill.name === 'tenant-only'), 'default 租户不应看到团队目录技能');
  });

  test('DELETE /api/workspaces/:id 默认保护会话，force=1 解绑后删除', async () => {
    const dir = join(tmp, 'project', 'delete-me');
    mkdirSync(dir, { recursive: true });
    const project = started!.store.addWorkspace(dir, '待删工作区');
    const session = started!.store.createSession('', '', 'default', dir, project.id);
    const denied = await fetch(`${base}/api/workspaces/${project.id}`, {
      method: 'DELETE',
      headers: { [MUTATION_TOKEN_HEADER]: TOKEN },
    });
    assert.equal(denied.status, 409);
    const deniedBody = await jsonOf<{ sessions?: number; error?: string }>(denied);
    assert.equal(deniedBody.sessions, 1);
    assert.match(String(deniedBody.error), /force=1/);
    assert.equal(started!.store.getSession(session.id)?.workspaceId, project.id);

    const forced = await fetch(`${base}/api/workspaces/${project.id}?force=1`, {
      method: 'DELETE',
      headers: { [MUTATION_TOKEN_HEADER]: TOKEN },
    });
    assert.equal(forced.status, 200);
    assert.equal(started!.store.getSession(session.id)?.workspaceId, undefined, 'force 删除应解绑会话身份');
    assert.equal(started!.store.getSession(session.id)?.workspace, dir, '兼容路径仍保留');
  });
});

describe('A6-c 审批一次性凭据', () => {
  test('凭据登记处：铸发稳定、一次性、错值/重放/超时分别拒', () => {
    const reg = new ApprovalTokenRegistry();
    const id = 'a-1';
    const t = reg.issue(id, 'sess', Date.now() + 60_000);
    assert.match(t, /^[0-9a-f]{32}$/, '随机 16 字节 hex');
    assert.equal(reg.issue(id, 'sess', Date.now() + 60_000), t, '同一挂起重复列举拿同一枚');
    assert.equal(reg.verify(id, '0'.repeat(32)), 'invalid', '错凭据须拒');
    assert.equal(reg.verify(id, t), 'ok', '正确凭据通过');
    assert.equal(reg.verify(id, t), 'invalid', '一次性：重放必拒');
    const gone = reg.issue('a-2', undefined, Date.now() - 1);
    assert.equal(reg.verify('a-2', gone), 'expired', '挂起已超时不再接受');
    assert.deepEqual(
      decideCredentialAuthorization({ enabled: false, supplied: true, valid: false }),
      { allowed: false, reason: 'invalid' },
      '过期凭据不得按宽松模式放行',
    );
    reg.prune(new Set(['a-1']));
    assert.equal(reg.size(), 1, '剪枝后只留仍在挂起的条目');
  });

  test('强制模式：缺凭据 401、错凭据 403（先于执行器判定）', async () => {
    process.env.MAHARNESS_APPROVAL_TOKEN = '1';
    const missing = await post('/api/approvals/app-x', { approved: true });
    assert.equal(missing.status, 401, '强制模式缺一次性凭据应 401');
    const bad = await fetch(`${base}/api/approvals/app-x`, {
      method: 'POST',
      headers: { ...TOKEN_HDR, 'x-maharness-approval-token': 'f'.repeat(32) },
      body: JSON.stringify({ approved: true }),
    });
    assert.equal(bad.status, 403, '凭据不匹配应 403');
    delete process.env.MAHARNESS_APPROVAL_TOKEN;
  });

  test('local 默认强制；显式 0 才允许无凭据兼容调用', async () => {
    const missing = await post('/api/approvals/app-y', { approved: true });
    assert.equal(missing.status, 401, '本地默认也不能盲发审批');
    process.env.MAHARNESS_APPROVAL_TOKEN = '0';
    try {
      const r = await post('/api/approvals/app-y', { approved: true });
      assert.notEqual(r.status, 401, '显式兼容模式不该因为没带凭据就拒绝');
      assert.notEqual(r.status, 403);
    } finally {
      delete process.env.MAHARNESS_APPROVAL_TOKEN;
    }
  });

  test('GET /api/approvals 形状不变（挂起项带 approvalToken 字段供前端接线）', async () => {
    const b = (await (await fetch(`${base}/api/approvals`)).json()) as { pending: Record<string, unknown>[] };
    assert.ok(Array.isArray(b.pending), 'pending 仍是数组');
    for (const item of b.pending) assert.equal(typeof item.approvalToken, 'string');
  });
});

describe('A6-3 策略注入旁路审批门', () => {
  test('通配 allow 需显式确认；具体工具名的 allow 不受影响', async () => {
    const blocked = await fetch(`${base}/api/rules/policy`, {
      method: 'PUT',
      headers: TOKEN_HDR,
      body: JSON.stringify({ scope: 'global', rules: [{ tool: '*', effect: 'allow' }] }),
    });
    assert.equal(blocked.status, 400, '{tool:"*",effect:"allow"} 不得静默写入');
    assert.match(String((await jsonOf(blocked)).error ?? ''), /审批门/);

    const ok = await fetch(`${base}/api/rules/policy`, {
      method: 'PUT',
      headers: TOKEN_HDR,
      body: JSON.stringify({ scope: 'global', rules: [{ tool: 'read_file', effect: 'allow' }], revision: await currentPolicyRevision() }),
    });
    assert.equal(ok.status, 200, '具体工具的 allow 属正常用法');

    const confirmed = await fetch(`${base}/api/rules/policy`, {
      method: 'PUT',
      headers: TOKEN_HDR,
      body: JSON.stringify({
        scope: 'global',
        rules: [{ tool: '*', effect: 'allow' }],
        confirm: true,
        revision: await currentPolicyRevision(),
      }),
    });
    assert.equal(confirmed.status, 200, '显式 confirm:true 可放行');
    assert.equal(
      ((await confirmed.json()) as { blanketAllow?: { tool: string }[] }).blanketAllow?.[0]?.tool,
      '*',
      '响应里如实回报整体放行状态',
    );

    // 复位：别把通配 allow 留给后续用例
    const reset = await fetch(`${base}/api/rules/policy`, {
      method: 'PUT',
      headers: TOKEN_HDR,
      body: JSON.stringify({ scope: 'global', rules: [], revision: await currentPolicyRevision() }),
    });
    assert.equal(reset.status, 200);
  });

  test('isBlanketAllow 只把「纯通配 + allow」算作整体放行', () => {
    assert.equal(isBlanketAllow({ id: '1', tool: '*', effect: 'allow' }), true);
    assert.equal(isBlanketAllow({ id: '2', tool: '**', effect: 'allow' }), true);
    assert.equal(isBlanketAllow({ id: '3', tool: '*', effect: 'deny' }), false, 'deny 不是旁路');
    assert.equal(isBlanketAllow({ id: '4', tool: 'powershell_*', effect: 'allow' }), false, '带具体前缀不算');
  });

  test('GET /api/security 报出安全姿态且不含任何密钥材料', async () => {
    const s = (await (await fetch(`${base}/api/security`)).json()) as Record<string, unknown>;
    assert.equal(s.mutationAuthRequired, true);
    assert.equal(s.mutationTokenHeader, MUTATION_TOKEN_HEADER);
    assert.equal(s.approvalTokenRequired, true);
    const text = JSON.stringify(s);
    assert.equal(text.includes(TOKEN), false, '状态接口不得回显 token');
    assert.equal(text.includes('v1:'), false, '不得回显凭据密文');
    const mk = s.masterKey as { available: boolean; state: string };
    assert.equal(mk.available, true);
    assert.equal((s.credentials as { hasMasterKey: boolean }).hasMasterKey, true);
    assert.equal(typeof (s.policy as { available: boolean }).available, 'boolean');
  });
});

describe('A7 密钥存储', () => {
  const KEY_A = Buffer.from('a1'.repeat(32), 'hex');
  const KEY_B = Buffer.from('b2'.repeat(32), 'hex');

  test('解密失败不再静默：ProviderRow.keyBroken + keyStatus() 明细，重录后自动摘除', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-keybroken-'));
    try {
      const s1 = new Store(join(dir, 'kb.db'), { secretKey: KEY_A });
      s1.upsertProvider({ id: 'p1', label: '甲', baseUrl: 'https://x.example', apiKey: 'sk-1', model: 'm' });
      s1.upsertProvider({ id: 'p2', label: '乙', baseUrl: 'https://y.example', apiKey: 'sk-2', model: 'm' });
      s1.close();

      // 换了主密钥：旧密文不可解 → 行级 keyBroken，状态接口给出「是谁、为什么」
      const s2 = new Store(join(dir, 'kb.db'), { secretKey: KEY_B });
      const rows = s2.listProviders();
      assert.equal(rows.find((r) => r.id === 'p1')?.keyBroken, true);
      assert.equal(rows.find((r) => r.id === 'p1')?.keyBrokenReason, 'decrypt-failed');
      assert.equal(rows.find((r) => r.id === 'p1')?.apiKey, '', '不可解时不返回垃圾值');
      const st = s2.keyStatus();
      assert.equal(st.hasMasterKey, true);
      assert.equal(st.hasCiphertext, true);
      assert.equal(st.broken.length, 2);
      assert.equal(st.broken[0]?.reason, 'decrypt-failed');

      // 重新录入密钥 → 故障标记自动摘掉，不留残余
      s2.upsertProvider({ id: 'p1', label: '甲', baseUrl: 'https://x.example', apiKey: 'sk-new', model: 'm' });
      assert.equal(s2.getProvider('p1')?.keyBroken, undefined);
      assert.equal(s2.getProvider('p1')?.apiKey, 'sk-new');
      assert.equal(s2.keyStatus().broken.length, 1, '只剩尚未重录的那个');
      s2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('无主密钥但库里有密文：标记 no-master-key（不再"看起来已配置"）+ 只读密文探测', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-nokey-'));
    try {
      const file = join(dir, 'nk.db');
      const s1 = new Store(file, { secretKey: KEY_A });
      s1.upsertProvider({ id: 'p1', label: '甲', baseUrl: 'https://x.example', apiKey: 'sk-1', model: 'm' });
      s1.close();
      assert.equal(hasEncryptedProviderKeys(file), true, '只读探测应认出 v1: 密文');
      const emptyDir = mkdtempSync(join(tmpdir(), 'mh-nodb-'));
      assert.equal(hasEncryptedProviderKeys(join(emptyDir, 'none.db')), false, '无库 = 无密文');
      rmSync(emptyDir, { recursive: true, force: true });

      const raw = new Store(file); // 不带密钥
      assert.equal(raw.getProvider('p1')?.keyBroken, true);
      assert.equal(raw.getProvider('p1')?.keyBrokenReason, 'no-master-key');
      assert.equal(raw.keyStatus().hasMasterKey, false);
      assert.equal(raw.keyStatus().hasCiphertext, true);
      raw.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('api_key 不可解时留空写入不覆盖既有密文（二次丢失防护）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-patch-'));
    try {
      const s = new Store(join(dir, 'p.db'), { secretKey: KEY_A });
      s.upsertProvider({ id: 'p1', label: '甲', baseUrl: 'https://x.example', apiKey: 'sk-keep', model: 'm' });
      s.upsertProvider({ id: 'p1', label: '甲改名', baseUrl: 'https://x.example', apiKey: '', model: 'm2' });
      assert.equal(s.getProvider('p1')?.apiKey, 'sk-keep', '空 key = 不改动');
      assert.equal(s.getProvider('p1')?.label, '甲改名', '其他字段照常更新');
      s.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('密钥文件异常 + 已有密文 → 拒绝重新生成（原字节不动）；显式授权才重建且先备份', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-seckey-'));
    try {
      const keyPath = join(dir, 'secret.key');
      writeFileSync(keyPath, 'abcdef-not-32-bytes', 'utf-8');
      const before = readFileSync(keyPath, 'utf-8');
      const info = resolveSecretKey(dir, { hasExistingCiphertext: () => true });
      assert.equal(info.state, 'malformed-preserved');
      assert.equal(info.key, undefined, '不该给出新密钥');
      assert.equal(readFileSync(keyPath, 'utf-8'), before, '异常文件字节必须原样保留');
      assert.match(info.message, /拒绝重新生成/);

      process.env.MAHARNESS_ALLOW_SECRET_KEY_RESET = '1';
      const forced = resolveSecretKey(dir, { hasExistingCiphertext: () => true });
      delete process.env.MAHARNESS_ALLOW_SECRET_KEY_RESET;
      assert.equal(forced.state, 'malformed-reset');
      assert.equal(forced.key?.length, 32);
      assert.ok(forced.backupPath && existsSync(forced.backupPath), '重建前必须留下原文件备份');
      assert.equal(readFileSync(forced.backupPath!, 'utf-8'), before);

      // 密钥文件缺失 + 有密文：仍生成（否则服务不可用），但状态必须说出来
      const dir2 = mkdtempSync(join(tmpdir(), 'mh-seckey2-'));
      try {
        const missing = resolveSecretKey(dir2, { hasExistingCiphertext: () => true });
        assert.equal(missing.state, 'created-with-ciphertext');
        assert.match(missing.message, /旧密文/);
        // 首启（无密钥、无密文）→ 与历史行为一致
        const dir3 = mkdtempSync(join(tmpdir(), 'mh-seckey3-'));
        try {
          const first = resolveSecretKey(dir3, { hasExistingCiphertext: () => false });
          assert.equal(first.state, 'created');
          assert.ok(first.key);
          assert.equal(isEncrypted(encryptSecret('x', first.key)), true);
        } finally {
          rmSync(dir3, { recursive: true, force: true });
        }
      } finally {
        rmSync(dir2, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('hardenSecretKeyPath 失败只告警不抛（加固绝不能挡住启动）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-acl-'));
    try {
      const f = join(dir, 'secret.key');
      writeFileSync(f, 'a1'.repeat(32), 'utf-8');
      process.env.MAHARNESS_SECRET_KEY_ACL = '0';
      assert.doesNotThrow(() => hardenSecretKeyPath(f), '关闭开关时不做事');
      delete process.env.MAHARNESS_SECRET_KEY_ACL;
      // 真实路径（Windows 会尝试 icacls）同样不允许抛出
      assert.doesNotThrow(() => hardenSecretKeyPath(f), 'icacls 失败也不阻断');
      assert.equal(readFileSync(f, 'utf-8'), 'a1'.repeat(32), '加固不该改动内容');
    } finally {
      process.env.MAHARNESS_SECRET_KEY_ACL = '0';
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
