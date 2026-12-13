/**
 * server/store/workspace-snapshot-types.ts —— 快照 JSON 读写与目录布局。
 *
 * 快照是运行明细，不建表；所有路径都限制在 run 目录内，回滚计划只读不写。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeniedReadPath, isProtectedWritePath, resolveInSandbox } from '../../kernel/sandbox';
import type { SnapshotEntry, SnapshotIndexOptions } from './snapshot-index';
import type { RunMeta, SnapshotConfig, SnapshotManifest, WorkspaceSnapshotOptions } from './workspace-snapshot-model';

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
    };
  }

  runDir(runId: string): string {
    return join(this.root, safeRunId(runId));
  }

  turnDir(runId: string, turn: number): string {
    return join(this.runDir(runId), safeTurn(turn));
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
