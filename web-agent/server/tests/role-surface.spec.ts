import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Kernel } from '../../kernel';
import type { RunRecord } from '../../kernel/run';
import type { ToolDef } from '../../kernel/types';
import type { Store } from '../db';
import { activationTools, resolveRoleSurface } from '../routes/role-surface';

const tool = (name: string): ToolDef => ({
  version: '2.0.0',
  permissions: [],
  outputSchema: {},
  name,
  description: name,
  parameters: { type: 'object', properties: {} },
  sideEffect: 'read',
  async handler() {
    return { ok: true };
  },
});

describe('角色工具面', () => {
  test('persona 激活面只取角色实际工具与首轮工具的交集', () => {
    assert.deepEqual(activationTools(['read_file', 'write_file', 'web_search'], [tool('read_file'), tool('web_search')]), [
      'read_file',
      'web_search',
    ]);
  });

  test('只读角色过滤写工具，并在角色提示词前保留基础提示词', () => {
    const kernel = {
      plugins: {
        capabilities: () => [{ kind: 'role', role: { id: 'reviewer', name: '审查者', systemPrompt: 'REVIEW', tools: 'readonly' } }],
      },
    } as unknown as Kernel;
    const store = { getSession: () => ({ role: 'reviewer' }) } as unknown as Store;
    const record = { sessionId: 'session-1' } as RunRecord;
    const surface = resolveRoleSurface(kernel, { getPrompt: () => 'BASE' }, store, record, [tool('read_file'), tool('write_file')], false);

    assert.deepEqual(
      surface.tools.map((item) => item.name),
      ['read_file'],
    );
    assert.equal(surface.systemPrompt, 'REVIEW\n\nBASE');
  });
});
