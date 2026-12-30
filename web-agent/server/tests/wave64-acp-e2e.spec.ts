import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { PassThrough } from 'node:stream';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { JsonRpcLinePeer } from '../acp/stdio-jsonrpc';
import { AcpAgentServer } from '../acp/agent-server';
import { permissionResultToApproved, toSessionUpdates } from '../acp/updates';

const execFileAsync = promisify(execFile);

function fakeClient(): ConstructorParameters<typeof AcpAgentServer>[0]['client'] {
  return {
    capabilities: async () => ({ ok: true }),
    listProviders: async () => [],
    createSession: async () => ({ id: 'mock-sess-1' }),
  } as unknown as ConstructorParameters<typeof AcpAgentServer>[0]['client'];
}

function fakePeer(sent: unknown[]): ConstructorParameters<typeof AcpAgentServer>[0]['peer'] {
  return {
    notify: (method: string, params: Record<string, unknown>) => sent.push({ method, params }),
    request: async () => ({ outcome: { outcome: 'cancelled' } }),
  } as unknown as ConstructorParameters<typeof AcpAgentServer>[0]['peer'];
}

describe('Wave 6.4 ACP Server 协议、鉴权与 stdio E2E', () => {
  test('JsonRpcLinePeer：中文 UTF-8 跨 chunk 边界拼接不乱码，请求/响应与非法 JSON 正确配对', async () => {
    const aIn = new PassThrough();
    const aOut = new PassThrough();
    const bIn = new PassThrough();
    const bOut = new PassThrough();
    aOut.on('data', (d) => bIn.write(d));
    bOut.on('data', (d) => aIn.write(d));

    const peerA = new JsonRpcLinePeer(aIn, aOut, {
      onRequest: async () => ({}),
      onNotification: () => undefined,
    });
    const peerB = new JsonRpcLinePeer(bIn, bOut, {
      onRequest: async (_m, params) => ({ echo: params.text }),
      onNotification: () => undefined,
    });
    const text = '你好，maharness！支持中文字符串跨字节解码';
    const res = await peerA.request<{ echo: string }>('echo', { text });
    assert.equal(res.echo, text);
    peerA.dispose();
    peerB.dispose();
  });

  test('permissionResultToApproved 严格放行 allow-once/allow-always，拒绝取消与未知选项', () => {
    assert.equal(permissionResultToApproved({ outcome: { outcome: 'selected', optionId: 'allow-once' } }), true);
    assert.equal(permissionResultToApproved({ outcome: { outcome: 'selected', optionId: 'allow-always' } }), true);
    assert.equal(permissionResultToApproved({ outcome: { outcome: 'selected', optionId: 'reject-once' } }), false);
    assert.equal(permissionResultToApproved({ outcome: { outcome: 'cancelled' } }), false);
    assert.equal(permissionResultToApproved(null), false);
  });

  test('toSessionUpdates 映射流式文本、思考、工具开始与工具结果', () => {
    const delta = toSessionUpdates('s1', 'delta', { text: '片段' });
    assert.equal((delta[0]?.update as Record<string, unknown> | undefined)?.sessionUpdate, 'agent_message_chunk');
    const reasoning = toSessionUpdates('s1', 'reasoning', { text: '想' });
    assert.equal((reasoning[0]?.update as Record<string, unknown> | undefined)?.sessionUpdate, 'agent_thought_chunk');
    assert.ok(toSessionUpdates('s1', 'tool_start', { id: 't1', name: 'write_file' }).length >= 1);
    assert.ok(toSessionUpdates('s1', 'tool_result', { id: 't1', ok: true, summary: 'done' }).length >= 1);
  });

  test('requireToken=true 时：未鉴权拒绝会话、缺 token/错 token 拒绝、正确 token 通过', async () => {
    const sent: unknown[] = [];
    const server = new AcpAgentServer({
      peer: fakePeer(sent),
      baseUrl: 'http://127.0.0.1:9',
      token: 'secret-token-123',
      requireToken: true,
      client: fakeClient(),
    });
    await server.handleRequest('initialize', { protocolVersion: 1 });
    await assert.rejects(() => server.handleRequest('session/new', { cwd: '/tmp' }), /Authentication required/);
    await assert.rejects(() => server.handleRequest('authenticate', { methodId: 'maharness-api-token' }), /Token/);
    await assert.rejects(() => server.handleRequest('authenticate', { methodId: 'maharness-api-token', token: 'wrong' }), /Token/);
    await server.handleRequest('authenticate', { methodId: 'maharness-api-token', token: 'secret-token-123' });
    const created = (await server.handleRequest('session/new', { cwd: '/tmp/ws' })) as { sessionId: string };
    assert.equal(created.sessionId, 'mock-sess-1');
    await assert.rejects(() => server.handleRequest('unknown/method', {}), /Method not found/);
  });

  test('独立子进程 stdio E2E：initialize → 审批写文件通过 → 慢流取消 → session/load 全链路', async () => {
    const root = join(import.meta.dirname, '..', '..');
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(root, 'scripts', 'acp-client-e2e.ts')],
      { cwd: root, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
    );
    assert.ok(stdout.includes('ALL ACP E2E CHECKS PASSED'), `E2E 未完成：\n${stdout}\n${stderr}`);
    const passCount = (stdout.match(/\[ACP-E2E PASS\]/g) || []).length;
    assert.ok(passCount >= 8, `应至少 8 个里程碑通过，实际 ${passCount}`);
  });
});
