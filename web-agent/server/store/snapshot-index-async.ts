/**
 * server/store/snapshot-index-async.ts —— 主线程侧的快照索引 worker 客户端。
 *
 * 按需懒启动单个 worker；请求期间 ref 保持进程存活，空闲后 unref 并在阈值后终止，
 * 不常驻占用线程/内存。worker 不可用时回退到同步索引，保证功能不回退。
 */
import { Worker } from 'node:worker_threads';
import { indexWorkspace, type SnapshotEntry, type SnapshotIndex, type SnapshotIndexOptions, type SnapshotSkip } from './snapshot-index';

const WORKER_URL = new URL('./snapshot-index-worker.ts', import.meta.url);
const WORKER_IDLE_MS = 10_000;

interface IndexJob {
  id: number;
  root: string;
  options: SnapshotIndexOptions;
}

type IndexResponse =
  | {
      id: number;
      ok: true;
      files: Array<[string, SnapshotEntry]>;
      skipped: SnapshotSkip[];
      truncated: boolean;
    }
  | { id: number; ok: false; error: string };

interface PendingJob {
  resolve: (index: SnapshotIndex) => void;
  reject: (error: Error) => void;
}

class SnapshotIndexWorkerClient {
  private worker?: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, PendingJob>();
  private idleTimer?: ReturnType<typeof setTimeout>;

  private startWorker(): Worker {
    const worker = new Worker(WORKER_URL);
    worker.on('message', (response: IndexResponse) => this.onMessage(response));
    worker.on('error', (error) => this.fail(error instanceof Error ? error : new Error(String(error))));
    worker.on('exit', (code) => {
      if (this.worker === worker) this.fail(new Error(`快照索引 worker 提前退出（code=${code}）`));
    });
    worker.unref();
    return worker;
  }

  private onMessage(response: IndexResponse): void {
    const job = this.pending.get(response.id);
    if (!job) return;
    this.pending.delete(response.id);
    if (response.ok) {
      job.resolve({
        files: new Map(response.files),
        skipped: response.skipped,
        truncated: response.truncated,
      });
    } else {
      job.reject(new Error(response.error));
    }
    this.settle();
  }

  private fail(error: Error): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const job of pending) job.reject(error);
    this.terminate();
  }

  private terminate(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const worker = this.worker;
    this.worker = undefined;
    if (worker) void worker.terminate().catch(() => undefined);
  }

  private settle(): void {
    if (this.pending.size > 0 || !this.worker) return;
    this.worker.unref();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.pending.size === 0) this.terminate();
    }, WORKER_IDLE_MS);
    this.idleTimer.unref?.();
  }

  index(root: string, options: SnapshotIndexOptions): Promise<SnapshotIndex> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    let worker = this.worker;
    if (!worker) {
      worker = this.startWorker();
      this.worker = worker;
    }
    const id = this.nextId++;
    worker.ref();
    return new Promise<SnapshotIndex>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const job: IndexJob = { id, root, options };
      worker.postMessage(job);
    });
  }

  /** 仅测试/关闭使用：终止空闲 worker，等待在途请求自然失败后由调用方回退。 */
  shutdown(): void {
    for (const job of this.pending.values()) job.reject(new Error('快照索引 worker 已关闭'));
    this.pending.clear();
    this.terminate();
  }
}

const client = new SnapshotIndexWorkerClient();

/** 在专用 worker 中建立工作区快照索引；失败时回退同步索引。 */
export async function indexWorkspaceAsync(root: string, options: SnapshotIndexOptions): Promise<SnapshotIndex> {
  try {
    return await client.index(root, options);
  } catch {
    return indexWorkspace(root, options);
  }
}

/** 测试/优雅退出使用：释放共享 worker。 */
export function shutdownSnapshotIndexWorker(): void {
  client.shutdown();
}
