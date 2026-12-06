import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const tmp = mkdtempSync(join(tmpdir(), 'mh-harness-profile-'));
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
process.env.AGENT_ALLOW_PRIVATE_URLS = '1';

const { startServer } = await import('../index');
const { refreshChatProviders } = await import('../routes/shared');
const base = `http://127.0.0.1:${port}`;
let started: Awaited<ReturnType<typeof startServer>> | undefined;
let sessionId = '';

before(async () => {
  started = await startServer();
  started.store.upsertProvider({
    id: 'profile-provider',
    label: 'Profile Provider',
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'profile-key',
    model: 'profile-model',
    protocol: 'openai',
  });
  started.store.upsertModel({
    providerId: 'profile-provider',
    modelId: 'profile-model',
    contextWindow: 32000,
    maxOutput: 4096,
    vision: 0,
    tools: 1,
    reasoning: 0,
    priceIn: 0,
    priceOut: 0,
    latencyMs: 0,
    privacyTier: 'local',
    riskLevel: 'low',
    source: 'manual',
    enabled: 1,
  });
  refreshChatProviders(started.kernel, started.store);
  sessionId = started.store.createSession('profile-model', 'profile-provider', 'default').id;
});

after(async () => {
  started?.server.close();
  started?.closeEnvWatcher();
  await started?.runs.shutdown();
  started?.store.close();
  try {
    await started?.kernel.stop();
  } catch {
    /* 清理失败不影响断言 */
  }
  rmSync(tmp, { recursive: true, force: true });
});

test('显式 freehand 任务落库时带 200 轮和单 shell 白名单', async () => {
  const response = await fetch(`${base}/api/v2/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: '跑一个自由任务', harnessProfile: 'freehand' }),
  });
  const raw = await response.text();
  assert.equal(response.status, 202, raw);
  const body = JSON.parse(raw) as {
    runId: string;
    run: { harnessProfile?: string; toolNames?: string[]; status: string };
  };
  assert.equal(body.run.harnessProfile, 'freehand');
  assert.deepEqual(body.run.toolNames, ['powershell_execute']);

  // prepare 在 launch 后才写入 maxTurns；等一轮事件循环足够，不需要等模型失败。
  await new Promise((resolve) => setTimeout(resolve, 300));
  const record = started!.store.runs.get(body.runId, 'default');
  assert.equal(record?.harnessProfile, 'freehand');
  assert.equal(record?.maxTurns, 200);
});

test('非法档位在路由层拒绝', async () => {
  const response = await fetch(`${base}/api/v2/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'x', harnessProfile: 'unbounded' }),
  });
  assert.equal(response.status, 400);
});
