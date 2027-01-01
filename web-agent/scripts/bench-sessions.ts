/**
 * scripts/bench-sessions.ts —— 长会话列表首屏基准（最后消息补水）。
 *
 * 默认在系统临时目录建 60 个会话 × 1000 条消息的独立库，
 * 用短事务灌数据后实测 Store.listSessionsPage 的 p50/p95 与结果正确性。
 *
 *   npm run bench:sessions
 *   npm run bench:sessions -- --sessions=60 --messages=1000 --page-size=50 --iterations=20 --json
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';

import { Store } from '../server/db';

interface Options {
  sessions: number;
  messages: number;
  pageSize: number;
  iterations: number;
  json: boolean;
}

function parseNumber(raw: string | undefined, fallback: number, min: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value >= min ? Math.trunc(value) : fallback;
}

function parseArgs(argv: string[]): Options {
  const get = (name: string): string | undefined => {
    const prefix = `--${name}=`;
    const inline = argv.find((arg) => arg.startsWith(prefix));
    if (inline) return inline.slice(prefix.length);
    const idx = argv.indexOf(`--${name}`);
    const next = idx >= 0 ? argv[idx + 1] : undefined;
    return next !== undefined && !next.startsWith('--') ? next : undefined;
  };
  return {
    sessions: parseNumber(get('sessions'), 60, 1),
    messages: parseNumber(get('messages'), 1000, 4),
    pageSize: parseNumber(get('page-size'), 50, 1),
    iterations: parseNumber(get('iterations'), 20, 1),
    json: argv.includes('--json'),
  };
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return Number((sorted[index] ?? 0).toFixed(3));
}

function seed(dir: string, options: Options): { dbPath: string; seedMs: number } {
  const dbPath = join(dir, 'sessions-bench.db');
  const schema = new Store(dbPath);
  schema.close();
  const raw = new Database(dbPath);
  const insertSession = raw.prepare(
    'INSERT INTO sessions (id,title,model,provider,mode,tenant_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
  );
  const insertMessage = raw.prepare('INSERT INTO messages (id,session_id,role,content,created_at) VALUES (?,?,?,?,?)');
  const started = performance.now();
  raw.transaction(() => {
    for (let s = 0; s < options.sessions; s += 1) {
      const sid = `bench-s${s}`;
      insertSession.run(sid, `会话 ${s}`, 'bench-model', 'bench-provider', 'normal', 'default', 10_000 + s, 10_000 + s);
      for (let m = 0; m < options.messages; m += 1) {
        const role = m % 4 === 0 ? 'user' : m % 4 === 1 ? 'assistant' : 'tool';
        insertMessage.run(`${sid}-m${m}`, sid, role, `content ${s} ${m}`, 1_000_000 + m * 10 + s);
      }
    }
  })();
  raw.close();
  return { dbPath, seedMs: Number((performance.now() - started).toFixed(3)) };
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const dir = mkdtempSync(join(tmpdir(), 'mh-bench-sessions-'));
  try {
    const { dbPath, seedMs } = seed(dir, options);
    const store = new Store(dbPath);
    try {
      const first = store.listSessionsPage('default', options.pageSize);
      const samples: number[] = [];
      let last = first;
      for (let i = 0; i < options.iterations; i += 1) {
        const started = performance.now();
        last = store.listSessionsPage('default', options.pageSize);
        samples.push(performance.now() - started);
      }
      const expectedRows = Math.min(options.sessions, options.pageSize);
      let expectedIndex = options.messages - 1;
      while (expectedIndex >= 0 && expectedIndex % 4 >= 2) expectedIndex -= 1;
      const expectedRole = expectedIndex % 4 === 0 ? 'user' : 'assistant';
      const ok =
        last.length === expectedRows &&
        last.every((session) => {
          const match = /^content (\d+) (\d+)$/.exec(session.lastMsg ?? '');
          return (
            session.lastRole === expectedRole && match !== null && session.id === `bench-s${match[1]}` && Number(match[2]) === expectedIndex
          );
        });
      const report = {
        ok,
        sessions: options.sessions,
        messagesPerSession: options.messages,
        pageSize: options.pageSize,
        seedMs,
        p50Ms: percentile(samples, 0.5),
        p95Ms: percentile(samples, 0.95),
        rows: last.length,
      };
      if (options.json) {
        process.stdout.write(`${JSON.stringify(report)}\n`);
        return;
      }
      process.stdout.write(
        [
          `sessions=${report.sessions} messagesPerSession=${report.messagesPerSession} total=${report.sessions * report.messagesPerSession} seed=${report.seedMs}ms`,
          `listPage(${report.pageSize}) p50=${report.p50Ms}ms p95=${report.p95Ms}ms rows=${report.rows} ok=${report.ok}`,
        ].join('\n') + '\n',
      );
      if (!report.ok) process.exitCode = 1;
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main();
