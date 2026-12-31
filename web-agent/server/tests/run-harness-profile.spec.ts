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

async function waitIdle(): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (!started?.store.runs.active('default', sessionId).some((run) => !run.parentId)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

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
  // 等前一个 freehand run 因 ECONNREFUSED 彻底退出，避免残留任务占用 session 挤占后续用例。
  await new Promise((resolve) => setTimeout(resolve, 300));
  await waitIdle();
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

test('显式 maxTurns 覆盖档位预算并落库，非法值在路由层拒绝', async () => {
  const response = await fetch(`${base}/api/v2/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: '限制轮数', harnessProfile: 'freehand', maxTurns: 5 }),
  });
  const raw = await response.text();
  assert.equal(response.status, 202, raw);
  const body = JSON.parse(raw) as { runId: string };
  assert.equal(started!.store.runs.get(body.runId, 'default')?.maxTurns, 5);

  for (const bad of [0, 1.5, 501, '5']) {
    const rejected = await fetch(`${base}/api/v2/sessions/${sessionId}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '非法轮数', maxTurns: bad }),
    });
    assert.equal(rejected.status, 400, `maxTurns=${String(bad)}`);
  }
});

test('完全访问缺风险确认时拒绝创建', async () => {
  await waitIdle();
  const response = await fetch(`${base}/api/v2/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: '无确认 full', agentMode: 'full' }),
  });
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { code?: string }).code, 'FULL_ACCESS_RISK_NOT_ACCEPTED');
});

test('完全访问写入快照、审计与 unrestricted 授权', async () => {
  await waitIdle();
  const response = await fetch(`${base}/api/v2/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: '确认 full',
      agentMode: 'full',
      confirmFullAccess: true,
      acceptFullAccessRisk: true,
    }),
  });
  const raw = await response.text();
  assert.equal(response.status, 202, raw);
  const body = JSON.parse(raw) as {
    runId: string;
    run: {
      agentMode?: string;
      modeSnapshot?: { access?: { approval?: string } };
      authorization?: {
        approval?: string;
        pluginDevelopment?: { enabled?: boolean; dependencies?: string[] };
      };
      fullAccessAudit?: { noticeVersion?: string };
    };
  };
  assert.equal(body.run.agentMode, 'full');
  assert.equal(body.run.modeSnapshot?.access?.approval, 'unrestricted');
  assert.equal(body.run.authorization?.approval, 'unrestricted');
  assert.equal(body.run.authorization?.pluginDevelopment?.enabled, true);
  assert.ok(Array.isArray(body.run.authorization?.pluginDevelopment?.dependencies));
  assert.ok(body.run.fullAccessAudit?.noticeVersion);
});

test('完全访问与计划模式冲突，显式 override 后退回 normal', async () => {
  await waitIdle();
  started!.store.updateSession(sessionId, { mode: 'plan', planPending: 1 });
  const blocked = await fetch(`${base}/api/v2/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'plan full', agentMode: 'full', confirmFullAccess: true, acceptFullAccessRisk: true }),
  });
  assert.equal(blocked.status, 409);
  assert.equal(((await blocked.json()) as { code?: string }).code, 'FULL_ACCESS_PLAN_CONFLICT');

  const allowed = await fetch(`${base}/api/v2/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: 'plan full override',
      agentMode: 'full',
      confirmFullAccess: true,
      acceptFullAccessRisk: true,
      overrideReadOnly: true,
    }),
  });
  assert.equal(allowed.status, 202);
  assert.equal(started!.store.getSession(sessionId)?.mode, 'normal');
});

test('persona 按任务目标与首轮工具目录过滤', () => {
  type ContextMessage = { context?: { id?: string } };
  assert.ok(started, 'server 应已启动');
  const chat = started.kernel.plugins.resolveService('service:chat') as {
    getUserContext?: (activation?: { objective?: string; activeTools?: readonly string[] }) => ContextMessage[];
  };
  const ids = (activation: { objective?: string; activeTools?: readonly string[] }) =>
    new Set((chat.getUserContext?.(activation) ?? []).map((message) => message.context?.id));

  const coding = ids({ objective: '修一个 TypeScript 类型错误', activeTools: ['read_file', 'edit_file'] });
  assert.equal(coding.has('document-rules'), false);
  assert.equal(coding.has('mcp-rules'), false);
  assert.equal(coding.has('vision-rules'), false);

  const document = ids({ objective: '读取这个 PDF 文档', activeTools: ['read_file'] });
  assert.equal(document.has('document-rules'), true);

  const mcp = ids({ objective: '连接 MCP server 查数据', activeTools: ['read_file'] });
  assert.equal(mcp.has('mcp-rules'), true);

  const vision = ids({ objective: '看这张截图讲了什么', activeTools: ['read_file'] });
  assert.equal(vision.has('vision-rules'), true);

  const byTool = ids({ objective: '处理一下', activeTools: ['read_document_content'] });
  assert.equal(byTool.has('document-rules'), true);
});

test('空白默认人设不会生成空 user 消息', () => {
  type ContextMessage = { content: string | null; context?: { id?: string } };
  const chat = started?.kernel.plugins.resolveService('service:chat') as {
    getUserContext?: () => ContextMessage[];
  };
  const messages = chat.getUserContext?.() ?? [];
  assert.equal(
    messages.some((message) => message.context?.id === 'user-persona:0'),
    false,
  );
  assert.equal(
    messages.every((message) => Boolean(message.content?.trim())),
    true,
  );
});

test('/api/rules/effective 支持 activation 查询，未传时保持全量', async () => {
  type Effective = { applied: { id: string }[] };
  const view = async (query = ''): Promise<Effective> => {
    const response = await fetch(`${base}/api/rules/effective${query}`);
    const raw = await response.text();
    assert.equal(response.status, 200, raw);
    return JSON.parse(raw) as Effective;
  };

  const all = await view();
  assert.equal(new Set(all.applied.map((rule) => rule.id)).has('persona:document-rules'), true);

  const coding = await view(`?objective=${encodeURIComponent('修一个 TypeScript 类型错误')}&tools=read_file,edit_file`);
  assert.equal(new Set(coding.applied.map((rule) => rule.id)).has('persona:document-rules'), false);

  const document = await view(`?objective=${encodeURIComponent('处理一下')}&tools=read_document_content`);
  assert.equal(new Set(document.applied.map((rule) => rule.id)).has('persona:document-rules'), true);
});
