import { authHeaders, type ChatHandlers, type ErrorKind } from './api';
import type { RunInfo, RunStatus } from './run-api';
import { RunProjectionStore, type ProjectionSurface, type RuntimeStreamLease } from './run-projection';

export interface RunSubscriptionDeps {
  getRun: (id: string) => Promise<RunInfo>;
  activeRun: (run: RunInfo) => boolean;
  runLabels: Record<RunStatus, string>;
  dispatch: (event: string, data: Record<string, unknown>, handlers: Partial<ChatHandlers>) => void;
}

export interface RunProjectionOptions {
  store?: RunProjectionStore;
  surface?: ProjectionSurface;
  streamId?: string;
}

interface StreamProgress {
  cursor: number;
  errors: number;
  doneSeen: boolean;
}

interface ParsedFrame {
  seq: number;
  event: string;
  data: Record<string, unknown>;
}

const REFRESH_EVENTS = new Set(['state', 'usage', 'usage_status', 'message_queued', 'message_delivered']);
const FINAL_STATUSES = new Set<RunStatus>(['completed', 'failed', 'cancelled']);

function resolveProjection(runId: string, projection?: RunProjectionOptions): { store: RunProjectionStore; surface: ProjectionSurface } {
  if (projection?.store && projection.surface) return { store: projection.store, surface: projection.surface };
  const store = projection?.store ?? new RunProjectionStore();
  return { store, surface: store.openSession(`run:${runId}`) };
}

function parseSseBlock(block: string): ParsedFrame | undefined {
  let seq = Number.NaN;
  let event = '';
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith('id:')) seq = Number(line.slice(3));
    else if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trim());
  }
  if (!Number.isSafeInteger(seq) || !data.length) return undefined;
  try {
    const parsed = JSON.parse(data.join('\n')) as unknown;
    if (!parsed || typeof parsed !== 'object') return undefined;
    return { seq, event, data: parsed as Record<string, unknown> };
  } catch {
    return undefined;
  }
}

function errorKindFor(run: RunInfo): ErrorKind {
  if (run.status === 'cancelled') return 'aborted';
  if (run.problem?.code === 'DEADLINE_EXCEEDED') return 'deadline';
  if (run.problem?.code === 'REQUEST_TIMEOUT' || run.problem?.code === 'STREAM_INTERRUPTED') return 'transient';
  return 'upstream';
}

function applyTerminal(run: RunInfo, progress: StreamProgress, handlers: Partial<ChatHandlers>, deps: RunSubscriptionDeps): void {
  if (!progress.doneSeen && run.status === 'completed') {
    handlers.onDone?.({ content: run.answer ?? '', usage: { input: run.tokensIn, output: run.tokensOut }, cost: run.cost });
  } else if (run.status !== 'completed') {
    handlers.onError?.(run.error ?? deps.runLabels[run.status], errorKindFor(run));
  }
}

async function pumpStream(
  runId: string,
  body: ReadableStream<Uint8Array>,
  lease: RuntimeStreamLease,
  handlers: Partial<ChatHandlers>,
  deps: RunSubscriptionDeps,
  store: RunProjectionStore,
  progress: StreamProgress,
): Promise<'eof' | 'stop'> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return 'eof';
      // 保留原始换行，只在完整 buffer 上匹配边界：chunk 可能在 \r|\n 之间切开，
      // 逐块替换会把跨块的 CRLF 拆成残留 \r + \n，导致帧边界永久丢失。
      buffer += decoder.decode(value, { stream: true });
      let boundary = /\r?\n\r?\n/.exec(buffer);
      while (boundary) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        boundary = /\r?\n\r?\n/.exec(buffer);
        const frame = parseSseBlock(block);
        if (!frame) continue;
        const outcome = lease.accept(frame.seq, () => deps.dispatch(frame.event, frame.data, handlers));
        if (outcome === 'stale_cursor') continue;
        if (outcome !== 'applied') return 'stop';
        progress.cursor = frame.seq;
        progress.errors = 0;
        if (frame.event === 'done') progress.doneSeen = true;
        if (handlers.onRun && REFRESH_EVENTS.has(frame.event)) {
          const run = await deps.getRun(runId);
          if (!store.isCurrent(lease.surface)) return 'stop';
          handlers.onRun(run);
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function settleFinishedRun(
  runId: string,
  handlers: Partial<ChatHandlers>,
  deps: RunSubscriptionDeps,
  store: RunProjectionStore,
  lease: RuntimeStreamLease,
  progress: StreamProgress,
): Promise<'continue' | 'done'> {
  const run = await deps.getRun(runId);
  if (!store.isCurrent(lease.surface)) return 'done';
  handlers.onRun?.(run);
  if (deps.activeRun(run)) return 'continue';
  lease.close();
  const final = FINAL_STATUSES.has(run.status);
  if (final) {
    const turn = typeof run.eventCursor === 'number' ? run.eventCursor : progress.cursor;
    const outcome = store.handoff(lease.surface, runId, turn, () => applyTerminal(run, progress, handlers, deps));
    if (outcome === 'applied') handlers.onEnd?.();
    return 'done';
  }
  applyTerminal(run, progress, handlers, deps);
  handlers.onEnd?.();
  return 'done';
}

function waitForRetry(signal: AbortSignal | undefined, attempt: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve();
    };
    const timer = setTimeout(stop, Math.min(10000, 1000 * 2 ** Math.min(attempt, 3)));
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
  });
}

interface Attempt {
  lease: RuntimeStreamLease;
  body: ReadableStream<Uint8Array>;
}

async function openAttempt(
  id: string,
  projection: RunProjectionOptions | undefined,
  store: RunProjectionStore,
  surface: ProjectionSurface,
  lease: RuntimeStreamLease | undefined,
  progress: StreamProgress,
  signal: AbortSignal | undefined,
): Promise<Attempt | 'stop'> {
  const response = await fetch(`/api/v2/runs/${id}/events`, {
    headers: { ...authHeaders(), 'Last-Event-ID': String(lease?.cursor ?? progress.cursor) },
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`任务事件订阅失败（${response.status}）`);
  if (!store.isCurrent(surface)) return 'stop';
  const streamId = projection?.streamId ?? response.headers.get('X-Maharness-Stream-Id') ?? `run:${id}`;
  if (lease && lease.streamId === streamId) return { lease, body: response.body };
  const nextAfter = lease?.cursor ?? progress.cursor;
  lease?.close();
  return { lease: store.beginStream(surface, id, streamId, nextAfter), body: response.body };
}

function reportDisconnected(error: unknown, store: RunProjectionStore, surface: ProjectionSurface, handlers: Partial<ChatHandlers>): void {
  if (!store.isCurrent(surface)) return;
  handlers.onError?.(`订阅已断开，任务仍保存在任务列表：${error instanceof Error ? error.message : String(error)}`, 'network');
}

/** 带单写者/位置游标/会话读栅栏的运行事件订阅；断线自动从已应用游标续传。 */
export async function subscribeRunWithProjection(
  id: string,
  handlers: Partial<ChatHandlers>,
  deps: RunSubscriptionDeps,
  signal?: AbortSignal,
  after = 0,
  projection?: RunProjectionOptions,
): Promise<void> {
  const { store, surface } = resolveProjection(id, projection);
  if (!store.isCurrent(surface)) return;
  const progress: StreamProgress = { cursor: Math.max(0, Math.floor(after)), errors: 0, doneSeen: false };
  let lease: RuntimeStreamLease | undefined;
  try {
    while (!signal?.aborted) {
      if (!store.isCurrent(surface)) return;
      try {
        const attempt = await openAttempt(id, projection, store, surface, lease, progress, signal);
        if (attempt === 'stop') return;
        lease = attempt.lease;
        if ((await pumpStream(id, attempt.body, lease, handlers, deps, store, progress)) === 'stop') return;
        if ((await settleFinishedRun(id, handlers, deps, store, lease, progress)) === 'done') return;
      } catch (error) {
        if (signal?.aborted) return;
        progress.errors += 1;
        if (progress.errors >= 8) {
          reportDisconnected(error, store, surface, handlers);
          return;
        }
      }
      handlers.onStatus?.('正在重新连接任务…');
      await waitForRetry(signal, progress.errors);
    }
  } finally {
    lease?.close();
  }
}
