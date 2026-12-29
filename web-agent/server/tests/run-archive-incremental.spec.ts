import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type Database from 'better-sqlite3';
import type { LLMMessage } from '../../kernel/types';
import type { RunCheckpoint, RunRecord } from '../../kernel/run';
import { Store } from '../db';
import { checkpointHandler } from '../run/executor-support';
import type { RunAccount } from '../run/usage';

function historyMessages(n: number, start = 0): LLMMessage[] {
  return Array.from({ length: n }, (_, k) => {
    const i = start + k;
    return { role: i % 2 === 0 ? 'user' : 'assistant', content: `消息 ${i} 的正文与执行上下文` };
  });
}

function countHistoryInserts(store: Store, fn: () => void): { inserted: number; prepares: number } {
  const db = (store as unknown as { db: Database.Database }).db;
  const origPrepare = db.prepare.bind(db);
  let inserted = 0;
  let prepares = 0;
  (db as { prepare: unknown }).prepare = ((sql: string) => {
    const stmt = origPrepare(sql);
    if (!sql.includes('INSERT OR IGNORE INTO run_history_v2')) return stmt;
    prepares += 1;
    return new Proxy(stmt, {
      get(target, prop, receiver) {
        if (prop !== 'run') return Reflect.get(target, prop, receiver);
        return (...args: unknown[]) => {
          inserted += 1;
          return Reflect.apply(target.run, target, args);
        };
      },
    });
  }) as typeof db.prepare;
  try {
    fn();
  } finally {
    (db as { prepare: unknown }).prepare = origPrepare;
  }
  return { inserted, prepares };
}

describe('历史归档与检查点增量持久化', () => {
  test('重复归档同一历史不再执行 INSERT/序列化，只写新增消息，跨连接重启也不重插', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mh-archive-inc-'));
    const file = join(dir, 'archive.db');
    const store = new Store(file);
    try {
      const first = historyMessages(120);
      const initialWrite = countHistoryInserts(store, () => store.runs.archiveHistory('r-inc', first));
      assert.equal(initialWrite.inserted, 120, '首轮写入 120 条新消息');
      assert.ok(initialWrite.prepares <= 1, `同一事务复用预编译语句（prepare ${initialWrite.prepares} 次，旧实现为 120 次）`);

      assert.equal(
        countHistoryInserts(store, () => {
          for (let pass = 0; pass < 8; pass++) store.runs.archiveHistory('r-inc', first);
        }).inserted,
        0,
        '同一进程内重复归档已持久化历史应执行 0 条 INSERT',
      );

      const grown = [...first, ...historyMessages(5, 120)];
      assert.equal(countHistoryInserts(store, () => store.runs.archiveHistory('r-inc', grown)).inserted, 5, '历史增长 5 条时只写 5 条');

      store.close();
      const reopened = new Store(file);
      try {
        assert.equal(
          countHistoryInserts(reopened, () => reopened.runs.archiveHistory('r-inc', grown)).inserted,
          0,
          '重启后预热数据库已归档 id，也不应重新 INSERT 全量历史',
        );
      } finally {
        reopened.close();
      }
    } finally {
      try {
        store.close();
      } catch {
        /* 已关闭 */
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('checkpointHandler 不再每次写检查点重复 SELECT/parse 上一检查点 3 次', () => {
    const store = new Store(':memory:');
    try {
      const repo = store.runs;
      let checkpointReads = 0;
      const origCheckpoint = repo.checkpoint.bind(repo);
      repo.checkpoint = ((runId: string) => {
        checkpointReads += 1;
        return origCheckpoint(runId);
      }) as typeof repo.checkpoint;

      const record = { id: 'r-cp', tenantId: 'default', cost: 0 } as unknown as RunRecord;
      const account = { managed: true } as unknown as RunAccount;
      const initial = {
        runId: 'r-cp',
        turn: 0,
        stepIndex: 0,
        history: [],
        enabledTools: ['read'],
        releasedTools: [],
        selectedCapabilities: ['ctx-a'],
        capabilityResolution: 'keep',
      } as unknown as RunCheckpoint;

      const handler = checkpointHandler(repo, record, (messages) => messages, account, initial);
      const history = historyMessages(10);
      for (let turn = 1; turn <= 6; turn++) {
        handler(turn, history, undefined, undefined);
      }
      assert.equal(checkpointReads, 0, '注入初始检查点后 6 次保存应为 0 次额外 checkpoint() 读取');
      const saved = origCheckpoint('r-cp');
      assert.deepEqual(saved?.enabledTools, ['read'], '上一检查点的 enabledTools 元数据正确继承');
      assert.deepEqual(saved?.selectedCapabilities, ['ctx-a']);
      assert.equal(saved?.turn, 6);
    } finally {
      store.close();
    }
  });
});
