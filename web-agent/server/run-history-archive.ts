// server/run-history-archive.ts —— 历史消息增量归档（有界 LRU 记录已归档 message_id）
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { LLMMessage } from '../kernel/types';
import { defaultWriteQueue } from './store/write-queue';

export class HistoryArchiver {
  private readonly archiveIndex = new Map<string, Set<string>>();

  constructor(private readonly db: Database.Database) {}

  archive(runId: string, messages: LLMMessage[]): void {
    const known = this.archivedIds(runId);
    const pending = messages.filter((message) => !message.context?.id || !known?.has(message.context.id));
    if (pending.length === 0) return;
    defaultWriteQueue.run(() =>
      this.db.transaction(() => {
        const insert = this.db.prepare('INSERT OR IGNORE INTO run_history_v2 VALUES(?,?,?)');
        for (const message of pending) {
          message.context ??= {
            id: randomUUID(),
            source: message.role === 'tool' ? 'tool-observation' : 'conversation',
            scope: 'history',
            trust:
              message.role === 'tool' ? 'untrusted' : message.role === 'system' ? 'core' : message.role === 'user' ? 'user' : 'reference',
            retention: 'summarize',
          };
          insert.run(runId, message.context.id, JSON.stringify(message));
          known?.add(message.context.id);
        }
      })(),
    );
  }

  private archivedIds(runId: string): Set<string> | undefined {
    const cached = this.archiveIndex.get(runId);
    if (cached) {
      this.archiveIndex.delete(runId);
      this.archiveIndex.set(runId, cached);
      return cached;
    }
    const rows = this.db.prepare('SELECT message_id FROM run_history_v2 WHERE run_id=?').all(runId) as { message_id: string }[];
    if (rows.length > 50_000) return undefined; // 超大历史不常驻内存，走单事务批量 OR IGNORE
    const ids = new Set(rows.map((row) => row.message_id));
    this.archiveIndex.set(runId, ids);
    if (this.archiveIndex.size > 64) {
      const oldest = this.archiveIndex.keys().next().value;
      if (oldest !== undefined && oldest !== runId) this.archiveIndex.delete(oldest);
    }
    return ids;
  }
}
