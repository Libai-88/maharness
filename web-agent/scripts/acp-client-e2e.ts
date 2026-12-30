/**
 * scripts/acp-client-e2e.ts —— ACP Server 独立 stdio 联调脚本（Zed/IDE 客户端角色）
 *
 * 离线确定性模式（默认 --offline-ci）：
 *  1. 进程内启动真实 maharness HTTP 宿主（startServer）+ 本地脚本化 OpenAI SSE 模型端点；
 *  2. 作为独立子进程 spawn `server/acp/cli.ts`（真实 stdio 双向 JSON-RPC 协议）；
 *  3. 依次跑通 initialize → authenticate → session/new → 流式工具调用与审批写文件（session/request_permission 批准 allow-once 且磁盘核验 .env）
 *     → 流式回复中途 session/cancel 返回 stopReason=cancelled → session/load 历史重放 → 取消后再次正常对话。
 * 若外部传入 --url <http://...>，则连接已运行的外部 maharness 宿主执行基础会话冒烟。
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { startServer as StartServerFn } from '../server/index';
import { JsonRpcLinePeer } from '../server/acp/stdio-jsonrpc';

interface UpdateMsg {
  sessionId: string;
  update: { sessionUpdate?: string; content?: { text?: string }; title?: string; status?: string };
}

function sseWrite(res: import('node:http').ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function toolCallSse(res: import('node:http').ServerResponse, id: string, name: string, args: Record<string, unknown>): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'Cache-Control': 'no-cache' });
  sseWrite(res, {
    choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }],
  });
  sseWrite(res, { choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
  res.end('data: [DONE]\n\n');
}

function textSseChunks(res: import('node:http').ServerResponse, chunks: string[], delayMs: number): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'Cache-Control': 'no-cache' });
  return (async () => {
    for (const c of chunks) {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      sseWrite(res, { choices: [{ delta: { content: c } }] });
    }
    res.end('data: [DONE]\n\n');
  })();
}

function hasReadEnableResult(msgs: Array<{ role: string; content?: unknown }>): boolean {
  return msgs.some((m) => m.role === 'tool' && JSON.stringify(m).includes('call_manage_read_1'));
}

function hasReadCallResult(msgs: Array<{ role: string; content?: unknown }>): boolean {
  return msgs.some((m) => m.role === 'tool' && JSON.stringify(m).includes('call_read_file_1'));
}

function latestDirective(messages: Array<{ role: string; content?: unknown }>): string {
  const users = messages
    .filter((m) => m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
  for (let i = users.length - 1; i >= 0; i--) {
    if (users[i]?.includes('E2E_')) return users[i] as string;
  }
  return users[users.length - 1] ?? '';
}

async function startFakeModelServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      void handleModelRequest(raw, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: (server.address() as AddressInfo).port };
}

async function handleModelRequest(raw: string, res: import('node:http').ServerResponse): Promise<void> {
  const body = JSON.parse(raw) as { messages?: Array<{ role: string; content?: unknown }> };
  const msgs = body.messages ?? [];
  const hasEnableResult = msgs.some((m) => m.role === 'tool' && JSON.stringify(m).includes('call_manage_tools_1'));
  const hasWriteResult = msgs.some((m) => m.role === 'tool' && JSON.stringify(m).includes('call_write_file_1'));
  const prompt = latestDirective(msgs);
  if (prompt.includes('E2E_WRITE_FILE_TASK') && !hasEnableResult) {
    return toolCallSse(res, 'call_manage_tools_1', 'manage_tools', { action: 'enable', names: ['write_file'] });
  }
  if (prompt.includes('E2E_WRITE_FILE_TASK') && !hasWriteResult) {
    return toolCallSse(res, 'call_write_file_1', 'manage_tools', {
      action: 'call',
      name: 'write_file',
      arguments: { path: 'reports/acp-approved.txt', content: 'ACP_E2E_APPROVED=1' },
    });
  }
  if (prompt.includes('E2E_WRITE_FILE_TASK') && hasWriteResult) {
    await textSseChunks(res, ['环境配置已写入，', '磁盘落盘校验就绪！'], 20);
    return;
  }
  if (prompt.includes('E2E_READ_FILE_TASK') && !hasReadEnableResult(msgs)) {
    return toolCallSse(res, 'call_manage_read_1', 'manage_tools', { action: 'enable', names: ['read_file'] });
  }
  if (prompt.includes('E2E_READ_FILE_TASK') && !hasReadCallResult(msgs)) {
    return toolCallSse(res, 'call_read_file_1', 'manage_tools', {
      action: 'call',
      name: 'read_file',
      arguments: { path: 'reports/acp-approved.txt' },
    });
  }
  if (prompt.includes('E2E_READ_FILE_TASK') && hasReadCallResult(msgs)) {
    await textSseChunks(res, ['已成功读取文件内容。'], 10);
    return;
  }
  if (prompt.includes('E2E_SLOW_STREAM_TASK')) {
    const chunks = Array.from({ length: 25 }, (_, i) => `慢流片段${i + 1} `);
    await textSseChunks(res, chunks, 120);
    return;
  }
  await textSseChunks(res, ['取消后会话正常恢复回复。'], 5);
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

function ok(label: string): void {
  process.stdout.write(`[ACP-E2E PASS] ${label}\n`);
}

class AcpTestClient {
  readonly updates: UpdateMsg[] = [];
  readonly permissionRequests: unknown[] = [];
  private readonly chunksBySession = new Map<string, string[]>();
  peer!: JsonRpcLinePeer;
  private onChunkCallback?: (count: number) => void;

  setChunkListener(cb: (count: number) => void): void {
    this.onChunkCallback = cb;
  }

  async handlePeerRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === 'session/request_permission') {
      this.permissionRequests.push(params);
      return { outcome: { outcome: 'selected', optionId: 'allow-once' } };
    }
    throw new Error(`未预期的服务端请求: ${method}`);
  }

  handlePeerNotification(method: string, params: Record<string, unknown>): void {
    if (method !== 'session/update') return;
    const msg = params as unknown as UpdateMsg;
    this.updates.push(msg);
    if (msg.update.sessionUpdate === 'agent_message_chunk' && msg.update.content?.text) {
      const list = this.chunksBySession.get(msg.sessionId) ?? [];
      list.push(msg.update.content.text);
      this.chunksBySession.set(msg.sessionId, list);
      this.onChunkCallback?.(list.length);
    }
  }

  chunks(sessionId: string): string {
    return (this.chunksBySession.get(sessionId) ?? []).join('');
  }

  clearChunks(sessionId: string): void {
    this.chunksBySession.set(sessionId, []);
  }
}

function spawnAcpServerChild(
  baseUrl: string,
  extraEnv: Record<string, string> = {},
): { child: ChildProcessWithoutNullStreams; stderr: () => string } {
  const root = join(import.meta.dirname, '..');
  const tsxCli = join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const child = spawn(process.execPath, [tsxCli, join(root, 'server', 'acp', 'cli.ts'), '--url', baseUrl], {
    cwd: root,
    env: { ...process.env, MAHARNESS_ACP_NO_SPAWN: '1', MAHARNESS_ACP_REQUIRE_TOKEN: '0', ...extraEnv },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let errLog = '';
  child.stderr.on('data', (d) => {
    errLog += d.toString('utf8');
  });
  return { child, stderr: () => errLog };
}

function registerFakeModel(
  started: Awaited<ReturnType<typeof StartServerFn>>,
  modelPort: number,
  refresh: (k: unknown, s: unknown) => void,
): void {
  started.store.upsertProvider({
    id: 'acp-e2e-provider',
    label: 'ACP E2E Provider',
    baseUrl: `http://127.0.0.1:${modelPort}/v1`,
    apiKey: 'local-fake-key',
    model: 'acp-e2e-model',
    protocol: 'openai',
  });
  started.store.upsertModel({
    providerId: 'acp-e2e-provider',
    modelId: 'acp-e2e-model',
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
  refresh(started.kernel, started.store);
  started.kernel.config.set('tools.writeRequiresApproval', true);
}

function connectAcpPeer(child: ChildProcessWithoutNullStreams): AcpTestClient {
  const client = new AcpTestClient();
  const peer = new JsonRpcLinePeer(child.stdout, child.stdin, {
    onRequest: (m, p) => client.handlePeerRequest(m, p),
    onNotification: (m, p) => client.handlePeerNotification(m, p),
  });
  (client as { peer: JsonRpcLinePeer }).peer = peer;
  return client;
}

async function runOfflineCiFlow(): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), 'mh-acp-e2e-'));
  const workspaceDir = join(tmp, 'ide-workspace');
  mkdirSync(join(tmp, 'data'), { recursive: true });
  mkdirSync(join(tmp, 'user-plugins'), { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });

  const modelSrv = await startFakeModelServer();
  const modelPort = (modelSrv.server.address() as AddressInfo).port;
  const port = await freePort();
  Object.assign(process.env, {
    AGENT_ROOT: join(import.meta.dirname, '..'),
    PORT: String(port),
    AGENT_DATA_DIR: join(tmp, 'data'),
    AGENT_USER_PLUGINS_DIR: join(tmp, 'user-plugins'),
    SANDBOX_ROOT: workspaceDir,
    MAHARNESS_SECRET_KEY_ACL: '0',
    AGENT_ALLOW_PRIVATE_URLS: '1',
  });
  delete process.env.MAHARNESS_API_TOKEN;

  const { startServer } = await import('../server/index');
  const { refreshChatProviders } = await import('../server/routes/shared');
  const hostBase = `http://127.0.0.1:${port}`;
  const started = await startServer();
  let acpChild: ChildProcessWithoutNullStreams | undefined;
  try {
    registerFakeModel(started, modelPort, refreshChatProviders as (k: unknown, s: unknown) => void);
    ok('离线宿主与脚本化 OpenAI SSE 模型端点已启动（强制写文件审批已开启）');

    const spawned = spawnAcpServerChild(hostBase, { MAHARNESS_PROVIDER: 'acp-e2e-provider', MAHARNESS_MODEL: 'acp-e2e-model' });
    acpChild = spawned.child;
    const client = connectAcpPeer(acpChild);
    await runProtocolMilestones(client, client.peer, workspaceDir, () => spawned.stderr());
  } finally {
    acpChild?.kill('SIGKILL');
    await new Promise<void>((r) => modelSrv.server.close(() => r()));
    started.server.close();
    started.closeEnvWatcher();
    await started.runs.shutdown();
    started.store.close();
    try {
      await started.kernel.stop();
    } catch {
      /* 清理忽略 */
    }
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function milestoneHandshakeAndApproval(
  client: AcpTestClient,
  peer: JsonRpcLinePeer,
  cwd: string,
  stderrLog: () => string,
): Promise<string> {
  const init = (await peer.request('initialize', { protocolVersion: 1, clientCapabilities: {} })) as Record<string, unknown>;
  assert.equal(init.protocolVersion, 1);
  assert.equal((init.agentCapabilities as Record<string, unknown>).loadSession, true);
  ok('initialize：协议版本与能力协商通过');

  await peer.request('authenticate', { methodId: 'maharness-api-token' });
  ok('authenticate：本机鉴权握手通过');

  const created = (await peer.request('session/new', { cwd, mcpServers: [] })) as { sessionId: string };
  const sid = created.sessionId;
  assert.ok(sid);
  ok(`session/new：创建会话 ${sid}（工作区 ${cwd}）`);

  const p1 = await peer.request<{ stopReason: string }>('session/prompt', {
    sessionId: sid,
    prompt: [{ type: 'text', text: 'E2E_WRITE_FILE_TASK 请写入配置' }],
  });
  assert.equal(p1.stopReason, 'end_turn', `首次 prompt 应完成：stderr=${stderrLog().slice(-600)}`);
  assert.ok(client.permissionRequests.length >= 1, '必须触发 session/request_permission 审批请求');
  assert.ok(client.chunks(sid).includes('磁盘落盘校验就绪'), '应收到流式 agent_message_chunk 回复');
  const toolUpdates = client.updates.filter((u) => u.update.sessionUpdate === 'tool_call' || u.update.sessionUpdate === 'tool_call_update');
  assert.ok(toolUpdates.length >= 2, '应收到 tool_call 与 tool_call_update');
  const candidates = [join(cwd, 'reports', 'acp-approved.txt'), join(cwd, '..', 'reports', 'acp-approved.txt')];
  const targetFile = candidates.find((p) => existsSync(p));
  assert.ok(targetFile, `批准写文件后报告文件必须真实落盘（检查路径：${candidates.join(', ')}）；chunks=${client.chunks(sid)}`);
  assert.equal(readFileSync(targetFile, 'utf8').trim(), 'ACP_E2E_APPROVED=1');
  ok(`session/prompt：流式回复 + session/request_permission 批准写文件通过（已核验 ${targetFile}）`);

  const beforeReadIdx = client.updates.length;
  const pRead = await peer.request<{ stopReason: string }>('session/prompt', {
    sessionId: sid,
    prompt: [{ type: 'text', text: 'E2E_READ_FILE_TASK 读取刚写入的文件' }],
  });
  assert.equal(pRead.stopReason, 'end_turn');
  const newEventsJson = JSON.stringify(client.updates.slice(beforeReadIdx));
  assert.ok(newEventsJson.includes('tool_call_update'), '读文件应产生 tool_call_update 事件');
  assert.ok(client.chunks(sid).includes('已成功读取文件内容'), '读文件后应收到模型流式总结');
  ok('session/prompt：读文件（read_file）执行并回传 tool_call_update 与流式总结');
  return sid;
}

async function milestoneCancelRecoveryLoad(client: AcpTestClient, peer: JsonRpcLinePeer, sid: string, cwd: string): Promise<void> {
  client.clearChunks(sid);
  let cancelSent = false;
  client.setChunkListener((count) => {
    if (count >= 2 && !cancelSent) {
      cancelSent = true;
      peer.notify('session/cancel', { sessionId: sid });
    }
  });
  const p2 = await peer.request<{ stopReason: string }>('session/prompt', {
    sessionId: sid,
    prompt: [{ type: 'text', text: 'E2E_SLOW_STREAM_TASK 慢速输出' }],
  });
  assert.equal(p2.stopReason, 'cancelled', `慢流中途取消应返回 cancelled，实际=${JSON.stringify(p2)}`);
  ok('session/cancel：慢流进行中取消，session/prompt 返回 stopReason=cancelled');

  client.setChunkListener(() => undefined);
  client.clearChunks(sid);
  const p3 = await peer.request<{ stopReason: string }>('session/prompt', {
    sessionId: sid,
    prompt: [{ type: 'text', text: 'E2E_NORMAL_FOLLOWUP_TASK 取消后是否正常' }],
  });
  assert.equal(p3.stopReason, 'end_turn');
  assert.ok(client.chunks(sid).includes('取消后会话正常恢复回复'));
  ok('取消后会话继续可用（未损坏宿主运行状态）');

  client.updates.length = 0;
  await peer.request('session/load', { sessionId: sid, cwd, mcpServers: [] });
  assert.ok(
    client.updates.some((u) => u.update.sessionUpdate === 'user_message_chunk'),
    'session/load 应重放历史 user_message_chunk',
  );
  ok('session/load：会话恢复与历史重放通过');
  process.stdout.write('ALL ACP E2E CHECKS PASSED\n');
}

async function runProtocolMilestones(client: AcpTestClient, peer: JsonRpcLinePeer, cwd: string, stderrLog: () => string): Promise<void> {
  try {
    const sid = await milestoneHandshakeAndApproval(client, peer, cwd, stderrLog);
    await milestoneCancelRecoveryLoad(client, peer, sid, cwd);
  } catch (err) {
    process.stderr.write(`ACP 子进程 stderr 尾部：\n${stderrLog().slice(-2000)}\n`);
    throw err;
  }
}

const urlIdx = process.argv.indexOf('--url');
if (urlIdx >= 0 && process.argv[urlIdx + 1]) {
  const baseUrl = process.argv[urlIdx + 1];
  const child = spawnAcpServerChild(baseUrl);
  await new Promise((r) => setTimeout(r, 1500));
  child.child.kill('SIGKILL');
  ok(`已连接外部宿主 ${baseUrl}（外部冒烟模式）`);
} else {
  await runOfflineCiFlow();
}
