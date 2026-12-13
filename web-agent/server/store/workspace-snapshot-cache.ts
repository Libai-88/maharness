/** 回滚计划的进程内缓存：只在单次服务进程内使用，不进入 API 或磁盘。 */
import { createHash } from 'node:crypto';
import type { SnapshotIndex } from './snapshot-index';
import type { RewindChange, RewindPlan } from './workspace-snapshot-types';

const DEFAULT_MERGE_BYTES = 32 * 1024 * 1024;
const DEFAULT_PLAN_TTL_MS = 60_000;
const MAX_PLAN_ENTRIES = 4;
const MAX_PLAN_MERGE_BYTES = 64 * 1024 * 1024;

/** 按 RewindChange 对象复用本次 apply 的 merge 字节，避免 staging 再跑一次 Git。 */
export class MergeBufferCache {
  private readonly entries = new Map<RewindChange, Buffer>();
  private bytes = 0;

  constructor(private readonly limit = DEFAULT_MERGE_BYTES) {}

  get size(): number {
    return this.bytes;
  }

  get(change: RewindChange): Buffer | undefined {
    return this.entries.get(change);
  }

  remember(change: RewindChange, data: Buffer): void {
    if (data.length > this.limit) return;
    const prior = this.entries.get(change);
    if (prior) this.bytes -= prior.length;
    while (this.bytes + data.length > this.limit) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.bytes -= this.entries.get(oldest.value)?.length ?? 0;
      this.entries.delete(oldest.value);
    }
    this.entries.set(change, data);
    this.bytes += data.length;
  }
}

/** 只缓存完整且无冲突的计划；指纹不匹配时 take 会丢弃旧条目。 */
export interface CachedRewindPlan {
  plan: RewindPlan;
  fingerprint: string;
  merged: MergeBufferCache;
  createdAt: number;
}

export function rewindPlanKey(runId: string, turn: number, workspace: string): string {
  return `${runId}\0${turn}\0${workspace}`;
}

export class RewindPlanCache {
  private readonly entries = new Map<string, CachedRewindPlan>();

  constructor(
    private readonly ttlMs = DEFAULT_PLAN_TTL_MS,
    private readonly maxEntries = MAX_PLAN_ENTRIES,
    private readonly maxMergedBytes = MAX_PLAN_MERGE_BYTES,
  ) {}

  set(key: string, plan: RewindPlan, fingerprint: string, merged: MergeBufferCache): void {
    this.entries.delete(key);
    if (plan.conflicts.length > 0 || !plan.complete || merged.size > this.maxMergedBytes) return;
    this.entries.set(key, { plan, fingerprint, merged, createdAt: Date.now() });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
    let total = 0;
    for (const entry of this.entries.values()) total += entry.merged.size;
    while (total > this.maxMergedBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      total -= this.entries.get(oldest.value)?.merged.size ?? 0;
      this.entries.delete(oldest.value);
    }
  }

  take(key: string, fingerprint: string): CachedRewindPlan | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (Date.now() - entry.createdAt > this.ttlMs || entry.fingerprint !== fingerprint) return undefined;
    return entry;
  }

  clearRun(runId: string): void {
    const prefix = `${runId}\0`;
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

function byPath<T extends { path: string }>(left: T, right: T): number {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

/** 工作区索引指纹；内容哈希已包含，无需把 mtime 纳入判断。 */
export function snapshotFingerprint(index: SnapshotIndex): string {
  const hash = createHash('sha256');
  hash.update(index.truncated ? 'truncated\n' : 'complete\n');
  for (const entry of [...index.files.values()].sort(byPath)) {
    hash.update(`${entry.path}\0${entry.size}\0${entry.hash}\n`);
  }
  for (const skip of [...index.skipped].sort(byPath)) {
    hash.update(`skip\0${skip.path}\0${skip.reason}\n`);
  }
  return hash.digest('hex');
}
