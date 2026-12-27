/**
 * server/tests/security-center.spec.ts —— 统一权限与审计中心 / 密钥轮换吊销 / 审计筛选导出回归。
 * 使用真实 startServer + 临时数据目录；断言响应中绝不出现任何明文密钥。
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const webAgentRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'mh-sec-center-'));
const dataDir = join(tmp, 'data');
const pluginsDir = join(tmp, 'plugins');
const workspaceDir = join(tmp, 'project', 'security-center-app');
for (const dir of [dataDir, pluginsDir, workspaceDir]) mkdirSync(dir, { recursive: true });

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

const PORT = await freePort();
process.env.AGENT_ROOT = webAgentRoot;
process.env.PORT = String(PORT);
process.env.AGENT_DATA_DIR = dataDir;
process.env.AGENT_USER_PLUGINS_DIR = pluginsDir;
process.env.SANDBOX_ROOT = workspaceDir;
process.env.MAHARNESS_SECRET_KEY_ACL = '0';

const { startServer } = await import('../index');
const { SecretVault } = await import('../cards/secret-vault');
const base = `http://127.0.0.1:${PORT}`;
const VAULT_REF = 'github/token';
const ORIGINAL_SECRET = 'ghp_original_secret_1234';
const ROTATED_SECRET = 'ghp_rotated_secret_5678';
const PROVIDER_SECRET = 'sk-provider-secret-9999';
let started: Awaited<ReturnType<typeof startServer>> | undefined;
const freshVault = () => new SecretVault(dataDir, started!.kernel.secrets);

const jsonOf = async <T = Record<string, unknown>>(res: Response): Promise<T> => (await res.json()) as T;
const postJson = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const vaultPath = `${base}/api/security/secrets/vault/${encodeURIComponent(VAULT_REF)}`;

before(async () => {
  started = await startServer();
  started.store.upsertProvider({
    id: 'sec-provider',
    label: '安全中心测试供应商',
    baseUrl: 'https://api.example.test/v1',
    apiKey: PROVIDER_SECRET,
    model: 'model-a',
    protocol: 'openai',
  });
  freshVault().set('default', VAULT_REF, ORIGINAL_SECRET);
  started.store.appendAuthorizationAudit({
    outcome: 'granted',
    subject: 'user-api',
    capability: 'workspace.permission',
    object: '/tmp/workspace',
    reason: 'developer:2',
  });
  started.store.appendAuthorizationAudit({
    outcome: 'denied',
    subject: 'anonymous',
    capability: 'http.mutation',
    object: 'POST /api/rules',
    reason: 'api-token-required',
  });
  started.store.appendAuthorizationAudit({
    outcome: 'granted',
    subject: 'user-api',
    capability: 'csv.injection',
    object: "=cmd|' /C calc'!A0",
    reason: 'x,y"z\nline',
  });
});

after(async () => {
  await started?.close();
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* 句柄迟释放 */
  }
});

describe('统一权限中心快照', () => {
  test('聚合工具/插件/MCP/规则/工作区/网络/密钥元数据，且不泄露明文密钥', async () => {
    const res = await fetch(`${base}/api/security/center`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    const center = await jsonOf<{
      workspace: { profile?: string } | null;
      tools: { total: number; approvalRequired: number; items: { name: string }[] };
      plugins: { total: number; items: { id: string }[] };
      mcp: { total: number; items: unknown[] };
      rules: { counts: { total: number }; items: unknown[] };
      network: { browserAllowPrivate: boolean };
      secrets: {
        providerCredentials: { id: string; apiKeyMasked: string; hasKey: boolean }[];
        vault: { available: boolean; entries: { ref: string; masked: string; rotationCount: number; version: number }[] };
      };
      audit: { total: number; byOutcome: { denied: number } };
    }>(res);
    assert.ok(center.tools.total > 0);
    assert.ok(center.tools.items.some((item) => item.name.length > 0));
    assert.ok(Array.isArray(center.plugins.items));
    assert.equal(typeof center.mcp.total, 'number');
    assert.equal(typeof center.rules.counts.total, 'number');
    assert.equal(typeof center.network.browserAllowPrivate, 'boolean');
    assert.equal(center.secrets.vault.available, true);
    const vaultEntry = center.secrets.vault.entries.find((entry) => entry.ref === VAULT_REF);
    assert.ok(vaultEntry);
    assert.equal(vaultEntry.masked, '••••1234');
    assert.equal(vaultEntry.version, 1);
    assert.equal(vaultEntry.rotationCount, 0);
    const provider = center.secrets.providerCredentials.find((item) => item.id === 'sec-provider');
    assert.ok(provider);
    assert.equal(provider.hasKey, true);
    assert.match(provider.apiKeyMasked, /^sk-p\*{4}9999$/);
    assert.ok(center.audit.total >= 3);
    assert.ok(center.audit.byOutcome.denied >= 1);
    const serialized = JSON.stringify(center);
    assert.equal(serialized.includes(ORIGINAL_SECRET), false, '不得回显保管库密钥明文');
    assert.equal(serialized.includes(PROVIDER_SECRET), false, '不得回显 Provider 密钥明文');
    assert.equal(serialized.includes('"ciphertext"'), false, '不得回显密文');
  });

  test('密钥清单接口返回相同元数据口径', async () => {
    const res = await fetch(`${base}/api/security/secrets`);
    assert.equal(res.status, 200);
    const body = await jsonOf<{ vault: { entries: { ref: string }[] }; providerCredentials: { id: string }[] }>(res);
    assert.ok(body.vault.entries.some((entry) => entry.ref === VAULT_REF));
    assert.ok(body.providerCredentials.some((item) => item.id === 'sec-provider'));
    assert.equal(JSON.stringify(body).includes(ORIGINAL_SECRET), false);
    assert.equal(JSON.stringify(body).includes(PROVIDER_SECRET), false);
  });

  test('只读角色访问权限中心/密钥/审计被 403 拒绝', async () => {
    const viewer = started!.store.createApiToken({ tenantId: 'default', role: 'readonly' });
    const headers = { 'x-maharness-token': viewer.token };
    for (const path of ['/api/security/center', '/api/security/secrets', '/api/security/audit']) {
      const res = await fetch(`${base}${path}`, { headers });
      assert.equal(res.status, 403, path);
      await res.arrayBuffer();
    }
    const rotate = await fetch(`${vaultPath}/rotate`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: ROTATED_SECRET }),
    });
    assert.equal(rotate.status, 403);
    await rotate.arrayBuffer();
  });
});

describe('密钥保管库轮换与吊销', () => {
  test('轮换递增版本与轮换计数、保留创建时间，并写入不含明文的授权审计', async () => {
    const before = freshVault()
      .list('default')
      .find((entry) => entry.ref === VAULT_REF);
    assert.ok(before);
    const res = await postJson(`/api/security/secrets/vault/${encodeURIComponent(VAULT_REF)}/rotate`, {
      value: ROTATED_SECRET,
    });
    assert.equal(res.status, 200);
    const body = await jsonOf<{
      ok: boolean;
      entry: { ref: string; masked: string; version: number; rotationCount: number; createdAt: number; rotatedAt: number | null };
    }>(res);
    assert.equal(body.ok, true);
    assert.equal(body.entry.ref, VAULT_REF);
    assert.equal(body.entry.masked, '••••5678');
    assert.equal(body.entry.version, 2);
    assert.equal(body.entry.rotationCount, 1);
    assert.equal(body.entry.createdAt, before.createdAt);
    assert.equal(typeof body.entry.rotatedAt, 'number');
    assert.equal(freshVault().get('default', VAULT_REF), ROTATED_SECRET);
    const audit = started!.store.queryAuthorizationAudit({ capability: 'secret.rotate', limit: 5 });
    assert.equal(audit.events[0]?.object, `vault:${VAULT_REF}`);
    assert.match(audit.events[0]?.reason ?? '', /••••5678 · v2/);
    assert.equal(JSON.stringify(audit).includes(ROTATED_SECRET), false, '审计不得包含密钥值');
    const centerText = await (await fetch(`${base}/api/security/center`)).text();
    assert.equal(centerText.includes(ROTATED_SECRET), false);
  });

  test('轮换参数边界：空值/非法引用 400、不存在引用 404', async () => {
    const empty = await postJson(`/api/security/secrets/vault/${encodeURIComponent(VAULT_REF)}/rotate`, { value: '   ' });
    assert.equal(empty.status, 400);
    await empty.arrayBuffer();
    const invalid = await postJson(`/api/security/secrets/vault/${encodeURIComponent('../escape')}/rotate`, { value: 'x' });
    assert.equal(invalid.status, 400);
    await invalid.arrayBuffer();
    const missing = await postJson(`/api/security/secrets/vault/${encodeURIComponent('missing.key')}/rotate`, { value: 'x' });
    assert.equal(missing.status, 404);
    await missing.arrayBuffer();
    assert.equal(freshVault().get('default', VAULT_REF), ROTATED_SECRET);
  });

  test('吊销后条目消失并记录 secret.revoke 审计，重复吊销 404', async () => {
    const res = await fetch(vaultPath, { method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(freshVault().has('default', VAULT_REF), false);
    const audit = started!.store.queryAuthorizationAudit({ capability: 'secret.revoke', limit: 5 });
    assert.equal(audit.events[0]?.object, `vault:${VAULT_REF}`);
    assert.match(audit.events[0]?.reason ?? '', /••••5678 · v2/);
    const again = await fetch(vaultPath, { method: 'DELETE' });
    assert.equal(again.status, 404);
    await again.arrayBuffer();
    const secrets = await jsonOf<{ vault: { entries: { ref: string }[] } }>(await fetch(`${base}/api/security/secrets`));
    assert.equal(
      secrets.vault.entries.some((entry) => entry.ref === VAULT_REF),
      false,
    );
  });
});

describe('授权审计筛选、分页与 CSV 导出', () => {
  test('按 outcome/q/时间筛选并返回准确总数', async () => {
    const res = await fetch(`${base}/api/security/audit?outcome=denied&q=api-token&limit=10`);
    assert.equal(res.status, 200);
    const page = await jsonOf<{ events: { outcome: string; reason: string }[]; total: number; limit: number }>(res);
    assert.equal(page.limit, 10);
    assert.ok(page.total >= 1);
    assert.ok(page.events.length >= 1);
    assert.ok(page.events.every((event) => event.outcome === 'denied'));
    assert.ok(page.events.some((event) => event.reason.includes('api-token')));
    const future = await fetch(`${base}/api/security/audit?from=${Date.now() + 60_000}`);
    const empty = await jsonOf<{ events: unknown[]; total: number }>(future);
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.events, []);
  });

  test('分页不重不漏，且拒绝非法过滤条件', async () => {
    const full = await jsonOf<{ total: number }>(await fetch(`${base}/api/security/audit?limit=500`));
    const p1 = await jsonOf<{ events: { id: number }[]; total: number }>(await fetch(`${base}/api/security/audit?limit=2&offset=0`));
    const p2 = await jsonOf<{ events: { id: number }[]; total: number }>(await fetch(`${base}/api/security/audit?limit=2&offset=2`));
    assert.equal(p1.total, full.total);
    assert.equal(p2.total, full.total);
    const ids = [...p1.events, ...p2.events].map((event) => event.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(p1.events[0]!.id > p2.events[0]!.id, '应按最新记录优先排序');
    for (const query of ['outcome=weird', 'from=not-a-date', 'format=xml', 'from=200&to=100']) {
      const bad = await fetch(`${base}/api/security/audit?${query}`);
      assert.equal(bad.status, 400, query);
      await bad.arrayBuffer();
    }
  });

  test('CSV 导出带 BOM/正确转义，并防御公式注入；响应不含密钥明文', async () => {
    const res = await fetch(`${base}/api/security/audit?format=csv&limit=500`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
    assert.match(res.headers.get('content-disposition') ?? '', /attachment; filename="maharness-audit-.*\.csv"/);
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应以 UTF-8 BOM 开头');
    const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '');
    assert.ok(text.startsWith('id,occurred_at_ms,occurred_at_iso,outcome,subject,capability,object,reason\r\n'));
    assert.ok(text.includes("'=cmd|' /C calc'!A0"), '公式前缀应被单引号中和');
    assert.ok(text.includes('"x,y""z\nline"'), '逗号/引号/换行应按 RFC 4180 转义');
    assert.equal(text.includes(ORIGINAL_SECRET), false);
    assert.equal(text.includes(ROTATED_SECRET), false);
    assert.equal(text.includes(PROVIDER_SECRET), false);
  });
});
