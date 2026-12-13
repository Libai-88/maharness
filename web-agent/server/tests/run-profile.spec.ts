import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { RunCheckpoint, RunRecord } from '../../kernel/run';
import type { ToolDef } from '../../kernel/types';
import { resolveToolsFor } from '../run/executor-support';
import { freehandSystemPrompt, HARNESS_PROFILES } from '../../core/chat/profile';
import { freehandTranscriptSeed } from '../run/create';

const tools: ToolDef[] = [
  ['powershell_execute', 'shell'],
  ['read_file', 'read'],
].map(([name, description]) => ({
  name,
  description,
  version: '1.0.0',
  permissions: [],
  sideEffect: 'read',
  parameters: { type: 'object' },
  outputSchema: { type: 'object' },
  handler: async () => ({ ok: true, data: {} }),
}));

function record(patch: Partial<RunRecord>): RunRecord {
  return { id: 'run-1', tenantId: 'default', ...patch } as RunRecord;
}

describe('production harness profile', () => {
  test('freehand 只放行 shell；guided 仍按完整工具面', () => {
    const runtime = { env: { tools: () => tools } } as unknown as Parameters<typeof resolveToolsFor>[0];
    const freehand = record({ harnessProfile: 'freehand', toolNames: ['powershell_execute'] });
    const freehandRepo = { get: () => freehand } as unknown as Parameters<typeof resolveToolsFor>[1];
    assert.deepEqual(resolveToolsFor(runtime, freehandRepo, freehand, { tools } as never)(), [tools[0]]);
    const guided = record({});
    const guidedRepo = { get: () => guided } as unknown as Parameters<typeof resolveToolsFor>[1];
    assert.deepEqual(resolveToolsFor(runtime, guidedRepo, guided, { tools } as never)(), tools);
  });

  test('freehand 默认 200 轮，并要求原生 tool_call', () => {
    assert.equal(HARNESS_PROFILES.freehand.maxTurns, 200);
    assert.match(freehandSystemPrompt(), /原生 tool_call/);
  });

  test('freehand transcript 种子保留工具证据并去掉 system', () => {
    const checkpoint: RunCheckpoint = {
      turn: 2,
      costUsd: 0,
      toolResults: [],
      history: [
        { role: 'system', content: 'runtime' },
        { role: 'user', content: '列目录' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'powershell_execute', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'c1', content: 'a.txt' },
        { role: 'assistant', content: '目录里只有 a.txt' },
      ],
    };
    const seed = freehandTranscriptSeed(record({ harnessProfile: 'freehand', status: 'completed', parentId: undefined }), checkpoint);
    assert.deepEqual(
      seed?.map((message) => message.role),
      ['user', 'assistant', 'tool', 'assistant'],
    );
    assert.equal(seed?.[1]?.tool_calls?.[0]?.id, 'c1');
  });

  test('freehand transcript 种子拒绝 guided / 未结束 / 子任务', () => {
    const checkpoint: RunCheckpoint = {
      turn: 1,
      costUsd: 0,
      toolResults: [],
      history: [{ role: 'user', content: 'x' }],
    };
    assert.equal(freehandTranscriptSeed(record({ harnessProfile: 'guided', status: 'completed' }), checkpoint), undefined);
    assert.equal(freehandTranscriptSeed(record({ harnessProfile: 'freehand', status: 'running' }), checkpoint), undefined);
    assert.equal(
      freehandTranscriptSeed(record({ harnessProfile: 'freehand', status: 'completed', parentId: 'parent' }), checkpoint),
      undefined,
    );
  });

  test('freehand transcript 种子截断到最近 200 条且不保留孤立 tool 开头', () => {
    const history = Array.from({ length: 205 }, (_, index) => ({
      role: index === 0 ? ('tool' as const) : ('user' as const),
      content: `m${index}`,
      ...(index === 0 ? { tool_call_id: 'c0' } : {}),
    }));
    const checkpoint: RunCheckpoint = { turn: 10, costUsd: 0, toolResults: [], history };
    const seed = freehandTranscriptSeed(record({ harnessProfile: 'freehand', status: 'completed' }), checkpoint);
    assert.equal(seed?.length, 200);
    assert.equal(seed?.[0]?.role, 'user');
    assert.equal(seed?.[0]?.content, 'm5');
  });
});
