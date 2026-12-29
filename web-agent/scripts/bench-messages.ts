/**
 * scripts/bench-messages.ts —— 长会话消息分页基准。
 *
 * 默认在系统临时目录建 5,000 条消息的独立库，不会接触 data/agent.db。
 * 输出首屏查询 p50/p95、首屏 JSON 体积、逐页翻完耗时与唯一性校验。
 *
 *   npm run bench:messages
 *   npm run bench:messages -- --messages=5000 --page-size=200 --iterations=60 --json
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { Store } from '../server/db';
import { decodeMessageCursor } from '../server/message-cursor';

interface Options {
  messages: number;
  pageSize: number;
  iterations: number;
  json: boolean;
  keep: boolean;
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
    messages: parseNumber(get('messages'), 5_000, 4),
    pageSize: Math.min(500, parseNumber(get('page-size'), 200, 1)),
    iterations: parseNumber(get('iterations'), 60, 1),
    json: argv.includes('--json'),
    keep: argv.includes('--keep'),
  };
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[index] ?? 0;
}

function round(value: number): number {
  return Number(value.toFixed(3));
}

function seedMessages(store: Store, sessionId: string, total: number): void {
  const turns = Math.ceil(total / 4);
  let written = 0;
  for (let turn = 1; turn <= turns && written < total; turn += 1) {
    store.addMessage({
      sessionId,
      role: 'user',
      content: `第 ${turn} 轮：请检查这个长会话在分页、滚动锚点和工具轮边界上的表现，保持上下文完整。`,
    });
    written += 1;
    if (written >= total) break;
    store.addMessage({
      sessionId,
      role: 'assistant',
      content: `第 ${turn} 轮旁白：先读取关键文件，再汇总结果。`,
      toolCalls: [{ id: `bench-call-${turn}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }],
    });
    written += 1;
    if (written >= total) break;
    store.addMessage({ sessionId, role: 'tool', content: `{"ok":true,"turn":${turn},"bytes":64}`, toolCallId: `bench-call-${turn}` });
    written += 1;
    if (written >= total) break;
    store.addMessage({ sessionId, role: 'assistant', content: `第 ${turn} 轮答复：分页结果已校验，工具调用与结果保持在同一页。` });
    written += 1;
  }
}

function measureFirstPage(store: Store, sessionId: string, options: Options) {
  const first = store.listMessagesPage(sessionId, options.pageSize);
  const samples: number[] = [];
  for (let index = 0; index < options.iterations; index += 1) {
    const start = performance.now();
    store.listMessagesPage(sessionId, options.pageSize);
    samples.push(performance.now() - start);
  }
  return {
    p50Ms: round(percentile(samples, 0.5)),
    p95Ms: round(percentile(samples, 0.95)),
    jsonBytes: Buffer.byteLength(JSON.stringify(first), 'utf8'),
    messages: first.messages.length,
    hasMore: first.hasMore,
    totalCost: first.totalCost,
    ok: first.messages.length > 0,
  };
}

function walkPages(store: Store, sessionId: string, options: Options) {
  const start = performance.now();
  const seen = new Set<string>();
  let cursor: string | null = null;
  let pages = 0;
  for (;;) {
    const decoded = cursor ? decodeMessageCursor(cursor) : undefined;
    const page = store.listMessagesPage(sessionId, options.pageSize, decoded ?? undefined);
    pages += 1;
    for (const message of page.messages) seen.add(message.id);
    if (!page.hasMore) break;
    if (!page.nextCursor) throw new Error('hasMore=true 但没有返回 nextCursor');
    cursor = page.nextCursor;
    if (pages > Math.ceil(options.messages / options.pageSize) + 10) throw new Error('分页游标未收敛，疑似死循环');
  }
  const totalMs = performance.now() - start;
  return {
    pages,
    totalMs: round(totalMs),
    avgMs: round(totalMs / Math.max(1, pages)),
    messages: seen.size,
    unique: seen.size === options.messages,
  };
}

function buildReport(store: Store, sessionId: string, options: Options, seedMs: number, dbPath: string) {
  const firstPage = measureFirstPage(store, sessionId, options);
  const pagination = walkPages(store, sessionId, options);
  const dbBytes = statSync(dbPath).size;
  return {
    ok: firstPage.ok && pagination.unique,
    messages: options.messages,
    pageSize: options.pageSize,
    iterations: options.iterations,
    seedMs: round(seedMs),
    firstPage,
    pagination,
    dbBytes,
    dbPath,
  };
}

function printReport(report: ReturnType<typeof buildReport>, options: Options): void {
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return;
  }
  process.stdout.write(
    [
      `messages=${report.messages} pageSize=${report.pageSize} seed=${report.seedMs}ms db=${(report.dbBytes / 1024 / 1024).toFixed(2)}MB`,
      `首屏 p50=${report.firstPage.p50Ms}ms p95=${report.firstPage.p95Ms}ms json=${report.firstPage.jsonBytes}B rows=${report.firstPage.messages}`,
      `翻页 pages=${report.pagination.pages} total=${report.pagination.totalMs}ms avg=${report.pagination.avgMs}ms unique=${report.pagination.messages}/${options.messages}`,
    ].join('\n') + '\n',
  );
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const root = mkdtempSync(join(tmpdir(), 'mh-bench-messages-'));
  const dbPath = join(root, 'bench.db');
  const store = new Store(dbPath);
  try {
    const session = store.createSession('bench-messages');
    const seedStart = performance.now();
    seedMessages(store, session.id, options.messages);
    const report = buildReport(store, session.id, options, performance.now() - seedStart, dbPath);
    printReport(report, options);
    if (!report.ok) throw new Error(`基准校验失败：唯一消息 ${report.pagination.messages}/${options.messages}`);
  } finally {
    store.close();
    if (options.keep) process.stderr.write(`保留临时库：${dbPath}\n`);
    else rmSync(root, { recursive: true, force: true });
  }
}

main();
