/**
 * server/store/workspace-snapshot-types.ts —— 快照 JSON 读写与目录布局。
 *
 * 快照是运行明细，不建表；所有路径都限制在 run 目录内，回滚计划只读不写。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { isDeniedReadPath, isProtectedWritePath, resolveInSandbox } from '../../kernel/sandbox';
import type { SnapshotEntry, SnapshotIndexOptions } from './snapshot-index';
import type {
  RewindChange,
  RewindResult,
  RunMeta,
  SnapshotConfig,
  SnapshotManifest,
  WorkspaceSnapshotOptions,
} from './workspace-snapshot-model';

export type {
  RewindChange,
  RewindConflict,
  RewindPlan,
  RewindResult,
  RunMeta,
  SnapshotConfig,
  SnapshotManifest,
  SnapshotTurn,
  SnapshotTurnList,
  WorkspaceSnapshotOptions,
} from './workspace-snapshot-model';
export { SnapshotConflictError } from './workspace-snapshot-model';

export const SCHEMA_VERSION = 1;
const DEFAULT_MAX_FILE_BYTES = 1_048_576;
const DEFAULT_MAX_FILES = 20_000;
const DEFAULT_MAX_RUN_BYTES = 268_435_456;
const DEFAULT_MAX_BLOB_BYTES = 67_108_864;
const DEFAULT_MAX_MERGE_CONCURRENCY = 4;
const MAX_MERGE_CONCURRENCY = 8;
const DEFAULT_MAX_TURNS = 200;

function clampMergeConcurrency(value: number | undefined): number {
  const requested = value ?? DEFAULT_MAX_MERGE_CONCURRENCY;
  const normalized = Number.isFinite(requested) ? Math.floor(requested) : DEFAULT_MAX_MERGE_CONCURRENCY;
  return Math.max(1, Math.min(MAX_MERGE_CONCURRENCY, normalized));
}

/** 一次遍历统计回滚结果，避免 apply 对 changes 重复 filter。 */
export function rewindSummary(changes: readonly RewindChange[]): Pick<RewindResult, 'restored' | 'deleted' | 'merged'> {
  let restored = 0;
  let deleted = 0;
  let merged = 0;
  for (const change of changes) {
    if (change.action === 'restore') restored++;
    else deleted++;
    if (change.mode === 'merge') merged++;
  }
  return { restored, deleted, merged };
}

function safeRunId(runId: string): string {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(runId)) throw new Error('运行标识不合法');
  return runId;
}

export function safeTurn(turn: number): string {
  if (!Number.isSafeInteger(turn) || turn < 0) throw new Error('轮次不合法');
  return `turn-${String(turn).padStart(4, '0')}`;
}

function under(root: string, candidate: string): boolean {
  const base = root.toLowerCase();
  const value = candidate.toLowerCase();
  return value === base || value.startsWith(base + sep);
}

export function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export function writeJson(file: string, value: unknown): void {
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value), 'utf8');
  rmSync(file, { force: true });
  renameSync(temp, file);
}

export function manifestFiles(manifest: SnapshotManifest | undefined): Map<string, SnapshotEntry> {
  return new Map((manifest?.files ?? []).map((entry) => [entry.path, entry]));
}

export function snapshotFile(turnDir: string, path: string): string {
  const start = resolve(turnDir, 'start');
  const file = resolve(start, ...path.split('/'));
  if (!under(start, file)) throw new Error(`快照路径越界: ${path}`);
  return file;
}

export function emptyManifest(runId: string, turn: number): SnapshotManifest {
  return {
    schemaVersion: SCHEMA_VERSION,
    runId,
    turn,
    phase: 'end',
    createdAt: 0,
    workspace: '',
    complete: false,
    files: [],
    skipped: [],
  };
}

/** 快照目录布局：run/turn 路径、元数据、清单读取与安全校验。 */
export class SnapshotLayout {
  readonly root: string;
  readonly projectRoot?: string;
  readonly config: SnapshotConfig;

  constructor(options: WorkspaceSnapshotOptions) {
    this.root = join(options.dataDir, 'workspace-snapshots');
    this.projectRoot = options.projectRoot;
    this.config = {
      maxFileBytes: Math.max(1024, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES),
      maxFiles: Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES),
      maxRunBytes: Math.max(1024, options.maxRunBytes ?? DEFAULT_MAX_RUN_BYTES),
      maxBlobBytes: Math.max(1024, options.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES),
      maxMergeConcurrency: clampMergeConcurrency(options.maxMergeConcurrency),
      maxTurns: Math.max(2, options.maxTurns ?? DEFAULT_MAX_TURNS),
    };
  }

  runDir(runId: string): string {
    return join(this.root, safeRunId(runId));
  }

  turnDir(runId: string, turn: number): string {
    return join(this.runDir(runId), safeTurn(turn));
  }

  blobPath(runId: string, hash: string): string {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('快照哈希不合法');
    return join(this.runDir(runId), 'blobs', hash);
  }

  readBlob(runId: string, hash: string): Buffer | undefined {
    try {
      const data = readFileSync(this.blobPath(runId, hash));
      return createHash('sha256').update(data).digest('hex') === hash ? data : undefined;
    } catch {
      return undefined;
    }
  }

  writeBlob(runId: string, hash: string, data: Buffer, budget?: number): number {
    const file = this.blobPath(runId, hash);
    if (existsSync(file)) {
      if (this.readBlob(runId, hash)) return 0;
      rmSync(file, { force: true });
    }
    if (budget !== undefined && data.length > budget) return 0;
    const dir = join(this.runDir(runId), 'blobs');
    mkdirSync(dir, { recursive: true });
    const temp = join(dir, `${hash}.${randomUUID()}.tmp`);
    writeFileSync(temp, data);
    try {
      renameSync(temp, file);
      return data.length;
    } catch (error) {
      rmSync(temp, { force: true });
      if (!existsSync(file)) throw error;
      return 0;
    }
  }

  private blobNames(runId: string): string[] {
    try {
      return readdirSync(join(this.runDir(runId), 'blobs'));
    } catch {
      return [];
    }
  }

  /** 当前 blob 目录占用；预算只限制新增，不因超限删除已有快照。 */
  blobBytes(runId: string): number {
    let total = 0;
    for (const name of this.blobNames(runId)) {
      try {
        total += statSync(join(this.runDir(runId), 'blobs', name)).size;
      } catch {
        /* 单文件消失不影响预算估算 */
      }
    }
    return total;
  }

  /** 删除没有被任何保留清单引用的 blob，以及崩溃遗留的临时文件。 */
  gcBlobs(runId: string): number {
    const dir = join(this.runDir(runId), 'blobs');
    const keep = new Set<string>();
    for (const turn of this.turnNumbers(runId)) {
      const turnDir = this.turnDir(runId, turn);
      for (const phase of ['start', 'end'] as const) {
        const manifest = this.readManifest(join(turnDir, `${phase}.json`), phase);
        for (const entry of manifest?.files ?? []) keep.add(entry.hash);
      }
    }
    let removed = 0;
    for (const name of this.blobNames(runId)) {
      if (/^[a-f0-9]{64}$/.test(name) && keep.has(name)) continue;
      try {
        rmSync(join(dir, name), { force: true });
        removed++;
      } catch {
        /* 单个清理失败不阻断新快照 */
      }
    }
    return removed;
  }

  /** 只清理 blob 临时文件，避免每轮都解析全部 manifest。 */
  cleanBlobTemps(runId: string): number {
    let removed = 0;
    for (const name of this.blobNames(runId)) {
      if (/^[a-f0-9]{64}$/.test(name)) continue;
      try {
        rmSync(join(this.runDir(runId), 'blobs', name), { force: true });
        removed++;
      } catch {
        /* 单个临时文件清理失败不阻断新快照 */
      }
    }
    return removed;
  }

  meta(runId: string): RunMeta | undefined {
    return readJson<RunMeta>(join(this.runDir(runId), 'run.json'));
  }

  saveMeta(runId: string, meta: RunMeta): void {
    mkdirSync(this.runDir(runId), { recursive: true });
    writeJson(join(this.runDir(runId), 'run.json'), meta);
  }

  disable(runId: string, workspace: string, reason: string): void {
    this.saveMeta(runId, { schemaVersion: SCHEMA_VERSION, workspace, disabled: reason, files: 0, bytes: 0 });
  }

  recordError(runId: string, workspace: string, error: unknown): void {
    const meta = this.meta(runId);
    if (meta?.disabled) return;
    const message = error instanceof Error ? error.message : String(error);
    try {
      this.saveMeta(runId, {
        schemaVersion: SCHEMA_VERSION,
        workspace,
        files: meta?.files ?? 0,
        bytes: meta?.bytes ?? 0,
        lastError: message,
        lastErrorAt: Date.now(),
      });
    } catch {
      /* 连 run.json 都写不了时只能放弃记录，不能影响任务本身 */
    }
  }

  clearError(runId: string, workspace: string): void {
    const meta = this.meta(runId);
    if (!meta?.lastError || meta.disabled) return;
    this.saveMeta(runId, {
      schemaVersion: SCHEMA_VERSION,
      workspace,
      files: meta.files,
      bytes: meta.bytes,
    });
  }

  get indexOptions(): SnapshotIndexOptions {
    return {
      projectRoot: this.projectRoot,
      maxFileBytes: this.config.maxFileBytes,
      maxFiles: this.config.maxFiles,
      maxBytes: this.config.maxRunBytes,
    };
  }

  priorStart(runId: string, turn: number): { dir: string; manifest: string } | undefined {
    const root = this.runDir(runId);
    const turns = this.turnNumbers(runId)
      .filter((value) => value < turn)
      .sort((a, b) => b - a);
    for (const value of turns) {
      const dir = join(root, safeTurn(value));
      if (existsSync(join(dir, 'start.json'))) return { dir, manifest: join(dir, 'start.json') };
    }
    return undefined;
  }

  turnNumbers(runId: string): number[] {
    let names: string[];
    try {
      names = readdirSync(this.runDir(runId));
    } catch {
      return [];
    }
    return names
      .map((name) => /^turn-(\d{4,})$/.exec(name)?.[1])
      .filter((value): value is string => value !== undefined)
      .map((value) => Number(value));
  }

  readManifest(file: string, phase: 'start' | 'end'): SnapshotManifest | undefined {
    const value = readJson<SnapshotManifest>(file);
    if (!value || value.schemaVersion !== SCHEMA_VERSION || value.phase !== phase || !Array.isArray(value.files)) return undefined;
    return value;
  }

  hasUnsafePath(workspace: string, path: string): boolean {
    try {
      const abs = resolveInSandbox(workspace, path);
      return isDeniedReadPath(abs, workspace, this.projectRoot) || isProtectedWritePath(abs, workspace, this.projectRoot);
    } catch {
      return true;
    }
  }

  rewindBaseline(runId: string, beforeTurn: number): { turn: number } | undefined {
    const value = readJson<{ turn?: number }>(join(this.runDir(runId), 'rewind.json'));
    return typeof value?.turn === 'number' && value.turn > beforeTurn ? { turn: value.turn } : undefined;
  }
}
