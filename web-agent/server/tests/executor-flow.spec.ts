import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { RunRecord } from '../../kernel/run';
import { consumeEvent, type RunLoopState } from '../run/executor-flow';

function harness() {
  const roles: { sessionId: string; role: string }[] = [];
  const record = {
    id: 'run-1',
    sessionId: 'session-1',
    status: 'running',
  } as RunRecord;
  const runtime = {
    publish: () => undefined,
    env: { store: { updateSession: (sessionId: string, patch: { role?: string }) => roles.push({ sessionId, role: patch.role ?? '' }) } },
  };
  const repo = { update: (current: RunRecord, patch: Partial<RunRecord>) => ({ ...current, ...patch }) };
  const state: RunLoopState = { reasoning: '', completed: false, forcedFinal: false };
  return { roles, record, runtime, repo, state };
}

describe('handoff 角色接管', () => {
  test('移交后把目标角色写入会话，供下一轮 prepare 切换提示词与工具范围', () => {
    const h = harness();
    consumeEvent(
      h.runtime as never,
      h.repo as never,
      h.record,
      { type: 'handoff', role: 'planner', objective: '拆解迁移步骤' },
      {} as never,
      h.state,
    );
    assert.deepEqual(h.roles, [{ sessionId: 'session-1', role: 'planner' }]);
  });

  test('交回主代理时清空 role，与命令重置语义一致', () => {
    const h = harness();
    consumeEvent(h.runtime as never, h.repo as never, h.record, { type: 'handoff', role: 'main', objective: '交回' }, {} as never, h.state);
    assert.deepEqual(h.roles, [{ sessionId: 'session-1', role: '' }]);
  });
});
