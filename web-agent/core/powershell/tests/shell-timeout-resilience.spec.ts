import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PluginContext, ToolContext, ToolDef } from '../../../kernel/plugin-api';
import { registerPowershellExecuteTool } from '../shell-tool';
import { ToolLoopBreaker } from '../../chat/repeat-breaker';

function captureTool(run: (...args: unknown[]) => Promise<unknown>): ToolDef {
  let captured: ToolDef | undefined;
  const ctx = {
    config: { get: <T>(_k: string, def?: T): T => def as T },
    register: (item: { kind: string; tool: ToolDef }) => {
      if (item.kind === 'tool') captured = item.tool;
    },
  } as unknown as PluginContext;
  registerPowershellExecuteTool(ctx, {
    maxOutput: 10000,
    assessCommand: () => ({ needsApproval: false, reason: '' }),
    powershellSideEffect: () => 'write',
    run: run as never,
  });
  if (!captured) throw new Error('powershell_execute not registered');
  return captured;
}

function tctx(): ToolContext {
  return {
    sandboxRoot: process.cwd(),
    turn: 1,
    approved: true,
    trace: { startStep: () => ({ id: 's', finish: () => {} }) },
    traceId: 's',
  } as unknown as ToolContext;
}

describe('Wave 6.7 shell 超时与外层看门狗协同', () => {
  test('powershell_execute 声明 executionTimeoutMs：内层 timeoutSec 生效且外层宽限 15s，不被 30s 默认硬超时截杀', () => {
    const tool = captureTool(async () => ({ code: 0, stdout: '', stderr: '' }));
    assert.equal(tool.executionTimeoutMs?.({ command: 'pytest', timeoutSec: 120 }), 135_000);
    assert.equal(tool.executionTimeoutMs?.({ command: 'pytest', timeoutSec: 600 }), 615_000);
    assert.equal(tool.executionTimeoutMs?.({ command: 'pytest' }), 135_000);
  });

  test('内层命令执行超时归一为 COMMAND_TIMEOUT（retryable、不触发杀 run）并给出后台执行指引', async () => {
    const tool = captureTool(async () => {
      throw new Error('命令执行超时（120s），已终止');
    });
    const result = (await tool.handler({ command: 'python -m pytest', timeoutSec: 120 }, tctx())) as {
      ok: boolean;
      error?: string;
      failure?: { code: string; retryable: boolean; outcome: string };
    };
    assert.equal(result.ok, false);
    assert.equal(result.failure?.code, 'COMMAND_TIMEOUT');
    assert.equal(result.failure?.retryable, true);
    assert.match(result.error ?? '', /command_start/);
    assert.equal(new ToolLoopBreaker(3).shouldStop(result), false);
  });
});
