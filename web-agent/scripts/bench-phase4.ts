/**
 * scripts/bench-phase4.ts —— 选择性 Rust 原生哈希的 A/B 基准。
 *
 * 同一临时工作区对比：
 *   1) TS 同步索引（主线程基线）
 *   2) worker 内 TS 索引（MAHARNESS_DISABLE_NATIVE_INDEX=1，Phase 3 基线）
 *   3) worker 内 Rust 并行哈希（本阶段）
 * 同步记录总耗时、主线程阻塞时间，并校验三种路径索引结果逐文件一致；Rust helper 缺失时自动跳过并退出 0。
 *
 *   npm run bench:phase4
 *   npm run bench:phase4 -- --files=2000 --file-bytes=16384 --iterations=3 --json
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { indexWorkspace, type SnapshotIndex, type SnapshotIndexOptions } from '../server/store/snapshot-index';
import { nativeIndexAvailable } from '../server/store/snapshot-index-native';
import { indexWorkspaceAsync, shutdownSnapshotIndexWorker } from '../server/store/snapshot-index-async';

interface Options {
  files: number;
  fileBytes: number;
  iterations: number;
  json: boolean;
}

interface Run {
  elapsedMs: number;
  mainBlockMs: number;
  result: SnapshotIndex;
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
    files: parseNumber(get('files'), 2000, 10, 10_000),
    fileBytes: parseNumber(get('file-bytes'), 16_384, 1024, 1_048_576),
    iterations: parseNumber(get('iterations'), 3, 1, 20),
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
  for (let dir = 0; dir < 16; dir++) {
    const target = join(workspace, `pkg-${dir}`, 'src');
    mkdirSync(target, { recursive: true });
    for (let index = dir; index < options.files; index += 16) {
      block.writeUInt32LE(index, 0);
      writeFileSync(join(target, `file-${index}.txt`), block);
    }
  }
  return workspace;
}

function signature(index: SnapshotIndex): string {
  return JSON.stringify({
    files: [...index.files.entries()].sort(([a], [b]) => a.localeCompare(b)),
    skipped: [...index.skipped].sort((a, b) => a.path.localeCompare(b.path)),
    truncated: index.truncated,
  });
}

function measureSync(workspace: string, options: SnapshotIndexOptions): Run {
  const started = performance.now();
  const result = indexWorkspace(workspace, options);
  const elapsedMs = performance.now() - started;
  return { elapsedMs, mainBlockMs: elapsedMs, result };
}

async function measureAsync(workspace: string, options: SnapshotIndexOptions): Promise<Run> {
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

async function measureAsyncMode(workspace: string, indexOptions: SnapshotIndexOptions, iterations: number, disableNative: boolean) {
  shutdownSnapshotIndexWorker();
  if (disableNative) process.env.MAHARNESS_DISABLE_NATIVE_INDEX = '1';
  else delete process.env.MAHARNESS_DISABLE_NATIVE_INDEX;
  try {
    await indexWorkspaceAsync(workspace, indexOptions); // 预热对应模式的 worker
    const runs: Run[] = [];
    for (let i = 0; i < iterations; i++) runs.push(await measureAsync(workspace, indexOptions));
    return runs;
  } finally {
    shutdownSnapshotIndexWorker();
  }
}

function summarize(options: Options, syncRuns: Run[], workerTsRuns: Run[], workerNativeRuns: Run[]) {
  const firstSync = syncRuns[0];
  const firstNative = workerNativeRuns[0];
  if (!firstSync || !firstNative) throw new Error('基准未产生有效结果');
  const expected = signature(firstSync.result);
  const equivalent =
    [...workerTsRuns, ...workerNativeRuns].every((run) => signature(run.result) === expected) && signature(firstNative.result) === expected;
  const tsSyncMs = median(syncRuns.map((run) => run.elapsedMs));
  const workerTsMs = median(workerTsRuns.map((run) => run.elapsedMs));
  const workerNativeMs = median(workerNativeRuns.map((run) => run.elapsedMs));
  return {
    workspace: { files: options.files, fileBytes: options.fileBytes, totalBytes: options.files * options.fileBytes },
    tsSync: { elapsedMs: round(tsSyncMs), mainBlockMs: round(median(syncRuns.map((run) => run.mainBlockMs))) },
    workerTs: {
      elapsedMs: round(workerTsMs),
      mainBlockMs: round(median(workerTsRuns.map((run) => run.mainBlockMs))),
    },
    workerNative: {
      elapsedMs: round(workerNativeMs),
      mainBlockMs: round(median(workerNativeRuns.map((run) => run.mainBlockMs))),
    },
    speedupWorkerTsToNative: round(workerTsMs / workerNativeMs),
    speedupSyncToWorkerNative: round(tsSyncMs / workerNativeMs),
    filesIndexed: firstSync.result.files.size,
    equivalent,
  };
}

function printReport(report: ReturnType<typeof summarize>, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(
    `[bench:phase4] ${report.workspace.files} files × ${report.workspace.fileBytes}B = ${(report.workspace.totalBytes / 1024 / 1024).toFixed(1)}MB`,
  );
  console.log(
    `[bench:phase4] tsSync=${report.tsSync.elapsedMs}ms(block ${report.tsSync.mainBlockMs}ms) workerTs=${report.workerTs.elapsedMs}ms(block ${report.workerTs.mainBlockMs}ms) workerNative=${report.workerNative.elapsedMs}ms(block ${report.workerNative.mainBlockMs}ms)`,
  );
  console.log(
    `[bench:phase4] speedup workerTs→native=${report.speedupWorkerTsToNative}x sync→workerNative=${report.speedupSyncToWorkerNative}x files=${report.filesIndexed} equivalent=${report.equivalent}`,
  );
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (!nativeIndexAvailable()) {
    console.log('[bench:phase4] 跳过：当前平台没有可用的 Rust maharness-native.exe');
    return;
  }
  const root = mkdtempSync(join(tmpdir(), 'mh-bench-phase4-'));
  try {
    const workspace = seedWorkspace(root, options);
    const indexOptions: SnapshotIndexOptions = {
      projectRoot: workspace,
      maxFileBytes: 1_048_576,
      maxFiles: 20_000,
      maxBytes: 256 * 1024 * 1024,
    };
    const syncRuns: Run[] = [];
    for (let i = 0; i < options.iterations; i++) syncRuns.push(measureSync(workspace, indexOptions));
    const workerTsRuns = await measureAsyncMode(workspace, indexOptions, options.iterations, true);
    const workerNativeRuns = await measureAsyncMode(workspace, indexOptions, options.iterations, false);
    delete process.env.MAHARNESS_DISABLE_NATIVE_INDEX;
    const report = summarize(options, syncRuns, workerTsRuns, workerNativeRuns);
    printReport(report, options.json);
    if (!report.equivalent) process.exitCode = 1;
  } finally {
    delete process.env.MAHARNESS_DISABLE_NATIVE_INDEX;
    shutdownSnapshotIndexWorker();
    rmSync(root, { recursive: true, force: true });
  }
}

await main();
