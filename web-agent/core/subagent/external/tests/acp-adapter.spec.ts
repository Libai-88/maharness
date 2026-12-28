import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AcpExternalAgentAdapter, selectPermissionOutcome } from '../acp-adapter';
import { createExternalAgentAdapter, normalizeExternalAgentConfigs } from '../registry';
import type { ExternalAgentConfig } from '../types';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'fake-acp-agent.mjs');
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function createAdapter(overrides: Partial<ExternalAgentConfig> = {}) {
  return new AcpExternalAgentAdapter({
    id: 'fake-acp',
    enabled: true,
    protocol: 'acp',
    command: process.execPath,
    args: [fixture],
    timeoutMs: 3000,
    minIntervalMs: 0,
    ...overrides,
  });
}

describe('原生 ACP live session 协议适配器', () => {
  test('initialize → session/new → session/prompt 流式收集文本并解析 usage', async () => {
    const engine = createAdapter();
    assert.equal(engine.protocol, 'acp');
    assert.deepEqual(engine.capabilities(), { read: true, review: true, write: false, resume: false });
    const result = await engine.run({ objective: 'hello acp world', mode: 'read', workspace: here });
    assert.equal(result.ok, true);
    assert.equal(result.answer, 'echo:hello acp wo');
    assert.match(result.externalSessionId ?? '', /^acp-sess-\d+-1$/);
    assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 30, totalTokens: 150, costUsd: 0.001 });
    assert.equal(result.costStatus, 'reported');
    assert.equal(result.attempts, 1);
    assert.equal(result.exitCode, 0);
    assert.equal(engine.status().running, 0);
  });

  test('sessionResume 开启时走 session/load 恢复同一会话；关闭时每次新建会话', async () => {
    const resumed = createAdapter({ sessionResume: true });
    const first = await resumed.run({ objective: 'first turn', mode: 'read', workspace: here });
    const second = await resumed.run({ objective: 'second turn', mode: 'review', workspace: here });
    assert.match(first.externalSessionId ?? '', /^acp-sess-\d+-1$/);
    assert.equal(second.externalSessionId, first.externalSessionId);
    assert.equal(second.ok, true);

    const fresh = createAdapter();
    const a = await fresh.run({ objective: 'one', mode: 'read', workspace: here });
    const b = await fresh.run({ objective: 'two', mode: 'read', workspace: here });
    assert.match(a.externalSessionId ?? '', /^acp-sess-\d+-1$/);
    assert.notEqual(b.externalSessionId, a.externalSessionId);
  });

  test('session/request_permission 按模式与 allowWrite 选择 outcome', async () => {
    const readEngine = createAdapter({ allowWrite: true });
    const readResult = await readEngine.run({ objective: 'permission check', mode: 'read', workspace: here });
    assert.equal(readResult.ok, true);
    assert.match(readResult.answer ?? '', /permission:opt-reject-once/);

    const writeEngine = createAdapter({ allowWrite: true });
    const writeResult = await writeEngine.run({ objective: 'permission check', mode: 'write', workspace: here });
    assert.match(writeResult.answer ?? '', /permission:opt-allow-once/);

    const noConsent = createAdapter({ allowWrite: false });
    const denied = await noConsent.run({ objective: 'permission check', mode: 'write', workspace: here });
    assert.match(denied.answer ?? '', /permission:opt-reject-once/);

    assert.deepEqual(selectPermissionOutcome({ options: [] }, 'write', true), { outcome: { outcome: 'cancelled' } });
    assert.deepEqual(
      selectPermissionOutcome(
        {
          options: [
            { optionId: 'a', kind: 'allow_always' },
            { optionId: 'r', kind: 'reject_always' },
          ],
        },
        'write',
        true,
      ),
      { outcome: { outcome: 'selected', optionId: 'a' } },
    );
  });

  test('客户端未声明 fs/terminal 能力时回绝代理侧请求（-32601）', async () => {
    const result = await createAdapter().run({ objective: 'fs-request please', mode: 'write', workspace: here });
    assert.equal(result.ok, true);
    assert.match(result.answer ?? '', /fs:-32601/);
  });

  test('取消时发送 session/cancel 并接收 cancelled stopReason', async () => {
    const engine = createAdapter();
    const controller = new AbortController();
    const started = Date.now();
    const pending = engine.run({ objective: 'slow task', mode: 'read', workspace: here, signal: controller.signal });
    await delay(60);
    controller.abort();
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'cancelled');
    assert.equal(result.cancelled, true);
    assert.ok(Date.now() - started < 1500, `取消耗时过长：${Date.now() - started}ms`);
    assert.equal(engine.status().running, 0);
  });

  test('超时终止空闲代理并返回 timeout', async () => {
    const engine = createAdapter({ timeoutMs: 200 });
    const started = Date.now();
    const result = await engine.run({ objective: 'hang forever', mode: 'read', workspace: here });
    assert.equal(result.ok, false);
    assert.equal(result.failure, 'timeout');
    assert.ok(Date.now() - started < 1800, `超时处理耗时过长：${Date.now() - started}ms`);
  });

  test('成本上限与拒绝/空响应 fail-closed', async () => {
    const costly = await createAdapter({ maxCostUsd: 0.1 }).run({ objective: 'costly run', mode: 'read', workspace: here });
    assert.equal(costly.ok, false);
    assert.equal(costly.failure, 'cost_exceeded');
    assert.equal(costly.costStatus, 'reported');
    assert.equal(costly.usage?.costUsd, 0.5);

    const refused = await createAdapter().run({ objective: 'refuse me', mode: 'read', workspace: here });
    assert.equal(refused.failure, 'invalid_output');
    const empty = await createAdapter().run({ objective: 'empty response', mode: 'read', workspace: here });
    assert.equal(empty.failure, 'invalid_output');
    assert.match(empty.error ?? '', /未返回文本内容/);
  });

  test('配置归一化与工厂：默认 jsonl，acp 创建原生 ACP 适配器，非法协议被拒绝', () => {
    const normalized = normalizeExternalAgentConfigs([
      { id: 'legacy', command: 'node' },
      { id: 'native', protocol: 'acp', command: 'node' },
      { id: 'bad', protocol: 'grpc', command: 'node' },
    ]);
    assert.equal(normalized.configs.length, 2);
    assert.equal(normalized.configs[0].protocol, 'jsonl');
    assert.equal(normalized.configs[1].protocol, 'acp');
    assert.match(normalized.errors.join('\n'), /protocol 仅支持 jsonl 或 acp/);
    assert.equal(createExternalAgentAdapter(normalized.configs[0]).protocol, 'jsonl');
    const native = createExternalAgentAdapter(normalized.configs[1]);
    assert.equal(native.protocol, 'acp');
    assert.equal(native instanceof AcpExternalAgentAdapter, true);
  });
});
