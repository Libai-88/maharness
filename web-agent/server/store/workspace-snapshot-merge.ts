/**
 * server/store/workspace-snapshot-merge.ts —— 行级三方合并。
 *
 * 用 `git merge-file` 把 start 相对 end 的改动反向合到当前文件：
 *   ours=current, base=end, theirs=start
 * 非重叠行保留用户改动，重叠行由 git 返回冲突，调用方整次拒绝。
 * Git 不可用、二进制或超时则返回 undefined，调用方退回安全冲突。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';

const MAX_MERGE_BYTES = 4 * 1024 * 1024;
const MERGE_TIMEOUT_MS = 5000;
const MAX_CONCURRENCY = 8;

function isText(data: Buffer): boolean {
  return data.length <= MAX_MERGE_BYTES && !data.includes(0);
}

/** 进程内并发门闩；所有 run 共用同一个 WorkspaceSnapshots 时共享上限。 */
export class MergeLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private readonly limit: number;

  constructor(limit: number) {
    const requested = Number.isFinite(limit) ? Math.floor(limit) : 1;
    this.limit = Math.max(1, Math.min(MAX_CONCURRENCY, requested));
  }

  get concurrency(): number {
    return this.limit;
  }

  get running(): number {
    return this.active;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active++;
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            this.active--;
            this.pump();
          });
      };
      if (this.active < this.limit) start();
      else this.queue.push(start);
    });
  }

  private pump(): void {
    while (this.active < this.limit) {
      const next = this.queue.shift();
      if (!next) return;
      next();
    }
  }
}

function runMerge(dir: string, ours: string, baseFile: string, theirs: string): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('git', ['merge-file', '-p', ours, baseFile, theirs], { windowsHide: true });
    } catch {
      rmSync(dir, { recursive: true, force: true });
      resolve(undefined);
      return;
    }
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (value: Buffer | undefined) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* Windows 子进程刚退出时目录可能短暂占用，不能影响合并结果 */
      }
      resolve(value);
    };
    timer = setTimeout(() => {
      child.kill();
      finish(undefined);
    }, MERGE_TIMEOUT_MS);
    timer.unref();
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_MERGE_BYTES) {
        child.kill();
        finish(undefined);
      } else {
        chunks.push(chunk);
      }
    });
    child.stderr?.resume();
    child.on('error', () => finish(undefined));
    child.on('close', (code) => finish(code === 0 ? Buffer.concat(chunks) : undefined));
  });
}

/** 成功返回合并后的字节；冲突、二进制或 Git 不可用返回 undefined。 */
export async function mergeSnapshotText(desired: Buffer, base: Buffer, current: Buffer): Promise<Buffer | undefined> {
  if (!isText(desired) || !isText(base) || !isText(current)) return undefined;
  const dir = mkdtempSync(join(tmpdir(), 'maharness-merge-'));
  const ours = join(dir, 'current');
  const baseFile = join(dir, 'base');
  const theirs = join(dir, 'desired');
  try {
    writeFileSync(ours, current);
    writeFileSync(baseFile, base);
    writeFileSync(theirs, desired);
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return undefined;
  }
  return runMerge(dir, ours, baseFile, theirs);
}
