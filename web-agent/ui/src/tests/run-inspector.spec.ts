import { describe, expect, it } from 'vitest';
import type { ModelCall, ModelInput, RunInfo, RunTool } from '../run-api';
import { summarizeRun } from '../run-inspector';

const run = (patch: Partial<RunInfo> = {}): RunInfo =>
  ({
    id: 'r1',
    sessionId: 's1',
    objective: '检查器测试',
    providerId: 'p',
    model: 'm',
    status: 'completed',
    cost: 0.12,
    tokensIn: 10,
    tokensOut: 5,
    createdAt: 1,
    updatedAt: 2,
    ...patch,
  }) as unknown as RunInfo;

const tool = (patch: Partial<RunTool> = {}): RunTool =>
  ({ id: 't1', name: 'read_file', status: 'succeeded', argsSummary: '', ...patch }) as RunTool;

const input = (patch: Partial<ModelInput> = {}): ModelInput =>
  ({
    id: 'i1',
    turn: 0,
    providerId: 'p',
    model: 'm',
    createdAt: 1,
    messages: [],
    tools: [],
    ...patch,
  }) as ModelInput;

describe('运行检查器摘要', () => {
  it('completed 但没有机器验收时明确标成“模型完成，未机器验收”', () => {
    const result = summarizeRun(run(), undefined, []);
    expect(result.claimedOnly).toBe(true);
    expect(result.verdict).toBe('模型完成，未机器验收');
    expect(result.ready).toBe(false);
  });

  it('统计工具、副作用、产物、子任务与调用次数', () => {
    const result = summarizeRun(
      run(),
      {
        tools: [
          tool({ status: 'succeeded', sideEffect: 'read', sideEffectOutcome: 'none' }),
          tool({ id: 't2', status: 'succeeded', sideEffect: 'write', sideEffectOutcome: 'applied' }),
          tool({ id: 't3', status: 'failed', sideEffect: 'external', sideEffectOutcome: 'not_started' }),
          tool({ id: 't4', status: 'unknown', sideEffect: 'irreversible', sideEffectOutcome: 'unknown' }),
          tool({ id: 't5', status: 'started', sideEffect: 'write' }),
        ],
        inputs: [],
        artifacts: [{ id: 'a1' } as never],
        children: [run({ id: 'r2', parentId: 'r1' })],
      },
      [{ id: 'c1' } as ModelCall],
    );
    expect(result.ready).toBe(true);
    expect(result.tools).toEqual({ total: 5, succeeded: 2, failed: 1, running: 1, unknown: 1 });
    expect(result.sideEffects).toEqual({ applied: 1, notStarted: 2, unknown: 1, readOnly: 1 });
    expect(result.artifacts).toBe(1);
    expect(result.children).toBe(1);
    expect(result.calls).toBe(1);
  });

  it('取最近一次上下文与恢复点，并保留失败归因', () => {
    const result = summarizeRun(
      run({ status: 'failed', problem: { code: 'REPEATED_TOOL_CALL', stage: 'tool', hint: '换策略' } }),
      {
        tools: [],
        children: [],
        artifacts: [],
        inputs: [
          input({ id: 'i1', usage: { inputTokens: 10, window: 100, outputReserve: 5 } }),
          input({
            id: 'i2',
            usage: { inputTokens: 20, window: 200, outputReserve: 5 },
            diagnostics: { messageTokens: 20, toolTokens: 5, sources: [], fingerprint: 'f', resumedFromTurn: 2, measurement: 'tokenizer' },
          }),
        ],
      },
      [],
    );
    expect(result.context).toEqual({ inputTokens: 20, window: 200, measurement: 'tokenizer' });
    expect(result.resumedFromTurn).toBe(2);
    expect(result.problem?.code).toBe('REPEATED_TOOL_CALL');
    expect(result.verdict).toBe('失败，未记录机器验收');
  });
});
