/**
 * scripts/bench-phase3.ts —— Phase 3 数据与流式热路径基准。
 *
 * 1) 快照索引：同一工作区分别用主线程同步索引与 worker 异步索引，对比耗时与主线程阻塞时间；
 * 2) SSE 扇出：同 tick 批量事件写入 6 个客户端，验证单事件只序列化一次且 cork 合并为每客户端一次底层写出。
 * 临时目录自动清理，不接触 data/agent.db。
 *
 *   npm run bench:phase3
 *   npm run bench:phase3 -- --files=800 --file-bytes=32768 --iterations=3 --json
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Response } from 'express';
import { indexWorkspace, type SnapshotIndex, type SnapshotIndexOptions } from '../server/store/snapshot-index';
import { indexWorkspaceAsync, shutdownSnapshotIndexWorker } from '../server/store/snapshot-index-async';
import { serializeSseEvent, writeSseFrame } from '../server/http/sse-visibility';

interface Options {
  files: number;
  fileBytes: number;
  iterations: number;
  events: number;
  clients: number;
  json: boolean;
}

function parseNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value))) : fallback;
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
    files: parseNumber(get('files'), 800, 10, 10_000),
    fileBytes: parseNumber(get('file-bytes'), 32_768, 1024, 1_048_576),
    iterations: parseNumber(get('iterations'), 3, 1, 20),
    events: parseNumber(get('events'), 2000, 10, 100_000),
    clients: parseNumber(get('clients'), 6, 1, 64),
    json: argv.includes('--json'),
  };
}

function round(value: number): number {
  return Number(value.toFixed(3));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function seedWorkspace(root: string, options: Options): string {
  const workspace = join(root, 'workspace');
  const block = Buffer.alloc(options.fileBytes, 7);
  for (let dir = 0; dir < 8; dir++) {
    const target = join(workspace, `pkg-${dir}`, 'src');
    mkdirSync(target, { recursive: true });
    for (let index = dir; index < options.files; index += 8) {
      block.writeUInt32LE(index, 0);
      writeFileSync(join(target, `file-${index}.txt`), block);
    }
  }
  return workspace;
}

function signature(index: SnapshotIndex): string {
  const sorted = [...index.files.values()].sort((a, b) => a.path.localeCompare(b.path));
  return `${sorted.length}:${sorted.reduce((sum, entry) => sum + entry.size, 0)}:${sorted[0]?.hash ?? ''}:${sorted.at(-1)?.hash ?? ''}`;
}

async function measureSync(workspace: string, options: SnapshotIndexOptions) {
  const started = performance.now();
  const result = indexWorkspace(workspace, options);
  const elapsedMs = performance.now() - started;
  return { elapsedMs, mainBlockMs: elapsedMs, result };
}

async function measureAsync(workspace: string, options: SnapshotIndexOptions) {
  const started = performance.now();
  let tickAt = 0;
  const ticked = new Promise<void>((resolve) => {
    setTimeout(() => {
      tickAt = performance.now();
      resolve();
    }, 0);
  });
  const result = await indexWorkspaceAsync(workspace, options);
  const elapsedMs = performance.now() - started;
  if (tickAt === 0) await ticked;
  return { elapsedMs, mainBlockMs: Math.max(0, tickAt - started), result };
}

class CorkableFakeResponse {
  frames: string[] = [];
  writableLength = 0;
  corkCalls = 0;
  uncorkCalls = 0;
  corked = false;
  private readonly buffer: string[] = [];

  cork(): void {
    this.corkCalls += 1;
    this.corked = true;
  }

  uncork(): void {
    this.uncorkCalls += 1;
    this.corked = false;
    if (this.buffer.length > 0) this.frames.push(this.buffer.join(''));
    this.buffer.length = 0;
  }

  write(chunk: string): boolean {
    if (this.corked) {
      this.buffer.push(String(chunk));
      return true;
    }
    this.frames.push(String(chunk));
    return true;
  }

  destroy(): void {}
}

async function benchSse(options: Options) {
  const clients = Array.from({ length: options.clients }, () => new CorkableFakeResponse());
  const started = performance.now();
  for (let index = 0; index < options.events; index++) {
    const frame = serializeSseEvent('trace.step', {
      sessionId: 'bench-session',
      tenantId: 'default',
      seq: index,
      text: 'x'.repeat(160),
    });
    if (!frame) throw new Error('SSE 序列化失败');
    for (const client of clients) writeSseFrame(client as unknown as Response, frame);
  }
  const encodeMs = performance.now() - started;
  await new Promise<void>((resolve) => process.nextTick(resolve));
  const framesPerClient = Math.min(...clients.map((client) => client.frames.length));
  const deliveredPerClient = clients.map((client) => client.frames.join('').split('event: event\n').length - 1);
  return {
    events: options.events,
    clients: options.clients,
    encodeAndWriteMs: round(encodeMs),
    underlyingWritesPerClient: framesPerClient,
    corkCallsPerClient: clients[0]?.corkCalls ?? 0,
    uncorkCallsPerClient: clients[0]?.uncorkCalls ?? 0,
    deliveredPerClient: deliveredPerClient.every((count) => count === options.events) ? options.events : -1,
  };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const root = mkdtempSync(join(tmpdir(), 'mh-bench-phase3-'));
  try {
    const workspace = seedWorkspace(root, options);
    const indexOptions: SnapshotIndexOptions = {
      projectRoot: workspace,
      maxFileBytes: 1_048_576,
      maxFiles: 20_000,
      maxBytes: 256 * 1024 * 1024,
    };
    const syncRuns: Array<{ elapsedMs: number; mainBlockMs: number; result: SnapshotIndex }> = [];
    for (let i = 0; i < options.iterations; i++) syncRuns.push(await measureSync(workspace, indexOptions));
    await indexWorkspaceAsync(workspace, indexOptions); // 预热 worker，不计入测量
    const asyncRuns: Array<{ elapsedMs: number; mainBlockMs: number; result: SnapshotIndex }> = [];
    for (let i = 0; i < options.iterations; i++) asyncRuns.push(await measureAsync(workspace, indexOptions));
    const firstSync = syncRuns[0];
    if (!firstSync) throw new Error('同步索引基准未产生结果');
    const expected = signature(firstSync.result);
    const equivalent = asyncRuns.every((run) => signature(run.result) === expected);
    const sse = await benchSse(options);
    const report = {
      workspace: { files: options.files, fileBytes: options.fileBytes, totalBytes: options.files * options.fileBytes },
      snapshotIndex: {
        syncMs: round(median(syncRuns.map((run) => run.elapsedMs))),
        syncMainBlockMs: round(median(syncRuns.map((run) => run.mainBlockMs))),
        asyncMs: round(median(asyncRuns.map((run) => run.elapsedMs))),
        asyncMainBlockMs: round(median(asyncRuns.map((run) => run.mainBlockMs))),
        filesIndexed: firstSync.result.files.size,
        equivalent,
      },
      sse,
    };
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(
        `[bench:phase3] workspace ${report.workspace.files} files × ${report.workspace.fileBytes}B = ${(report.workspace.totalBytes / 1024 / 1024).toFixed(1)}MB`,
      );
      console.log(
        `[bench:phase3] snapshotIndex sync=${report.snapshotIndex.syncMs}ms(block ${report.snapshotIndex.syncMainBlockMs}ms) async=${report.snapshotIndex.asyncMs}ms(mainBlock ${report.snapshotIndex.asyncMainBlockMs}ms) files=${report.snapshotIndex.filesIndexed} equivalent=${report.snapshotIndex.equivalent}`,
      );
      console.log(
        `[bench:phase3] sse events=${sse.events} clients=${sse.clients} encode=${sse.encodeAndWriteMs}ms underlyingWritesPerClient=${sse.underlyingWritesPerClient} deliveredPerClient=${sse.deliveredPerClient}`,
      );
    }
    if (!equivalent || sse.deliveredPerClient !== options.events) process.exitCode = 1;
  } finally {
    shutdownSnapshotIndexWorker();
    rmSync(root, { recursive: true, force: true });
  }
}

await main();
