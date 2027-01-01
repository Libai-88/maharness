/**
 * server/store/snapshot-index-worker.ts —— 快照索引工作线程入口。
 *
 * 工作区遍历、文件读取、SHA-256 与 git ls-files 同步子进程全部在 worker 中执行，
 * 避免大工作区快照阻塞主事件循环（HTTP/SSE/聊天流）。
 */
import { parentPort } from 'node:worker_threads';
import { indexWorkspace, type SnapshotEntry, type SnapshotIndexOptions, type SnapshotSkip } from './snapshot-index';
import { indexWorkspaceNative } from './snapshot-index-native';

interface IndexJob {
  id: number;
  root: string;
  options: SnapshotIndexOptions;
}

interface IndexSuccess {
  id: number;
  ok: true;
  files: Array<[string, SnapshotEntry]>;
  skipped: SnapshotSkip[];
  truncated: boolean;
}

interface IndexFailure {
  id: number;
  ok: false;
  error: string;
}

if (!parentPort) throw new Error('snapshot-index-worker 必须在 worker_threads 中运行');

parentPort.on('message', (job: IndexJob) => {
  let response: IndexSuccess | IndexFailure;
  try {
    const index = indexWorkspaceNative(job.root, job.options) ?? indexWorkspace(job.root, job.options);
    response = {
      id: job.id,
      ok: true,
      files: [...index.files.entries()],
      skipped: index.skipped,
      truncated: index.truncated,
    };
  } catch (error) {
    response = {
      id: job.id,
      ok: false,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    };
  }
  parentPort?.postMessage(response);
});
