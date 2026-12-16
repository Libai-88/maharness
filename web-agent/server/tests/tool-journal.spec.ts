import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { RunRecord } from '../../kernel/run';
import type { RunsRepo } from '../run/executor-start';
import { createToolJournal } from '../run/executor-flow';

test('createToolJournal：模型可见 tool_call_id 别名可读回，recent 返回外部 id', () => {
  const pages = new Map<string, { id: string; content: string; length: number; offset: number; truncated: boolean }>();
  const calls: { id: string; name: string; status: string }[] = [];
  const repo = {
    startTool: (_runId: string, id: string, name: string) => {
      calls.push({ id, name, status: 'running' });
    },
    finishTool: (_runId: string, id: string, result: { ok?: boolean }) => {
      const call = calls.find((item) => item.id === id);
      if (call) call.status = result.ok === false ? 'failed' : 'succeeded';
    },
    readTool: (_runId: string, id: string) => pages.get(id),
    latestTool: (_runId: string, name: string) => {
      const call = [...calls].reverse().find((item) => item.name === name && item.status === 'succeeded');
      return call ? pages.get(call.id) : undefined;
    },
    toolCalls: () => calls.map((item) => ({ ...item })),
  } as unknown as RunsRepo;
  const journal = createToolJournal(repo, { id: 'run-1' } as RunRecord);

  const failed = JSON.stringify({ ok: false, error: 'bad' });
  const succeeded = JSON.stringify({ ok: true, data: { items: [1] } });
  pages.set('uuid-failed', { id: 'uuid-failed', content: failed, length: failed.length, offset: 0, truncated: false });
  pages.set('uuid-ok', { id: 'uuid-ok', content: succeeded, length: succeeded.length, offset: 0, truncated: false });

  journal.start('uuid-failed', 'list_dir', '{}');
  journal.alias?.('call_failed', 'uuid-failed');
  journal.finish('uuid-failed', { ok: false, error: 'bad' } as never);

  journal.start('uuid-ok', 'read_file', '{}');
  journal.alias?.('call_ok', 'uuid-ok');
  journal.finish('uuid-ok', { ok: true } as never);

  assert.equal(journal.read('call_ok')?.id, 'uuid-ok');
  assert.equal(journal.read('uuid-ok')?.id, 'uuid-ok');
  assert.equal(journal.latest?.('read_file')?.id, 'uuid-ok');
  assert.deepEqual(journal.recent?.(5), [{ id: 'call_ok', name: 'read_file' }]);
});
