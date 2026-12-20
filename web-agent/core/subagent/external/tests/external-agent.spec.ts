import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { externalAgentsFromConfig } from '../registry';
import { JsonlExternalAgentAdapter } from '../process-adapter';
import { externalAgentToolDef } from '../tool';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'fake-agent.mjs');

function adapter() {
  return new JsonlExternalAgentAdapter({
    id: 'fake',
    enabled: true,
    command: process.execPath,
    args: [fixture],
    timeoutMs: 1500,
  });
}

describe('外部 Agent 只读适配器 MVP', () => {
  after(() => {
    delete process.env.MH_TEST_SECRET;
  });

  test('配置默认关闭，只有显式 enabled=true 才注册', () => {
    assert.deepEqual(externalAgentsFromConfig(undefined), []);
    assert.deepEqual(externalAgentsFromConfig([{ id: 'a', command: 'node' }]), []);
    const adapters = externalAgentsFromConfig([
      { id: 'a', command: 'node', enabled: false },
      { id: 'b', command: 'node', enabled: true, args: [] },
      { id: 'b', command: 'node', enabled: true },
      { id: '', command: 'node', enabled: true },
    ]);
    assert.deepEqual(
      adapters.map((item) => item.id),
      ['b'],
    );
  });

  test('JSONL 结果解析 usage，缺失 usage 时成本标 unknown 且不泄露父进程密钥环境', async () => {
    process.env.MH_TEST_SECRET = 'super-secret-token';
    const reported = await adapter().run({ objective: '审查改动', mode: 'review', workspace: tmpdir() });
    assert.equal(reported.ok, true);
    assert.equal(reported.answer, 'review:审查改动:leak:');
    assert.equal(reported.externalSessionId, 'external-session-1');
    assert.equal(reported.costStatus, 'reported');
    assert.deepEqual(reported.usage, { inputTokens: 11, outputTokens: 7, costUsd: 0.01 });

    const unknown = await adapter().run({ objective: 'unknown-cost 审查', mode: 'read', workspace: tmpdir() });
    assert.equal(unknown.ok, true);
    assert.equal(unknown.costStatus, 'unknown');
    assert.equal(unknown.usage, undefined);
  });

  test('非零退出、非法输出、超时与取消都返回结构化失败', async () => {
    const failed = await adapter().run({ objective: 'fail now', mode: 'read', workspace: tmpdir() });
    assert.equal(failed.ok, false);
    assert.equal(failed.failure, 'nonzero_exit');
    assert.equal(failed.exitCode, 3);

    const garbage = await adapter().run({ objective: 'garbage now', mode: 'read', workspace: tmpdir() });
    assert.equal(garbage.ok, false);
    assert.equal(garbage.failure, 'invalid_output');

    const timedOut = await adapter().run({ objective: 'slow now', mode: 'read', workspace: tmpdir(), timeoutMs: 30 });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.failure, 'timeout');

    const controller = new AbortController();
    const pending = adapter().run({ objective: 'slow cancel', mode: 'read', workspace: tmpdir(), signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    const cancelled = await pending;
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.failure, 'cancelled');
    assert.equal(cancelled.cancelled, true);
  });

  test('工具只向父级返回外部结果，并拒绝未配置或不存在的代理', async () => {
    const tool = externalAgentToolDef([adapter()]);
    const ctx = { sandboxRoot: tmpdir(), turn: 0 } as never;
    const ok = await tool.handler({ objective: '检查仓库', mode: 'read' }, ctx);
    assert.equal((ok as { ok: boolean }).ok, true);
    const missing = await tool.handler({ objective: '检查仓库', agentId: 'absent' }, ctx);
    assert.equal((missing as { ok: boolean }).ok, false);
  });
});
