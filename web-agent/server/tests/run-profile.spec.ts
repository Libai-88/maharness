import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { RunRecord } from '../../kernel/run';
import type { ToolDef } from '../../kernel/types';
import { resolveToolsFor } from '../run/executor-support';
import { freehandSystemPrompt, HARNESS_PROFILES } from '../../core/chat/profile';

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
    assert.deepEqual(
      resolveToolsFor(runtime, freehandRepo, freehand, { tools } as never)(),
      [tools[0]],
    );
    const guided = record({});
    const guidedRepo = { get: () => guided } as unknown as Parameters<typeof resolveToolsFor>[1];
    assert.deepEqual(resolveToolsFor(runtime, guidedRepo, guided, { tools } as never)(), tools);
  });

  test('freehand 默认 200 轮，并要求原生 tool_call', () => {
    assert.equal(HARNESS_PROFILES.freehand.maxTurns, 200);
    assert.match(freehandSystemPrompt(), /原生 tool_call/);
  });
});
