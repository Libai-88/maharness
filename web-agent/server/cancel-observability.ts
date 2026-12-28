/** 跨进程取消观测：记录 HTTP 取消请求到执行侧确认的往返、结果与失败分类（仅本机内存环形缓冲）。 */
import { sharedSingleton } from '../kernel/shared';

export interface CancelObservation {
  runId: string;
  tenantId?: string;
  resumable: boolean;
  outcome: 'accepted' | 'rejected';
  status?: string;
  ackMs: number;
  requestedAt: number;
  errorCode?: string;
}

export interface CancelObservationSnapshot {
  total: number;
  accepted: number;
  rejected: number;
  avgAckMs: number;
  p95AckMs: number;
  recent: CancelObservation[];
}

const MAX_OBSERVATIONS = 200;
const store = sharedSingleton('cancel-observations', () => [] as CancelObservation[]);

export function recordCancellation(input: Omit<CancelObservation, 'requestedAt'> & { requestedAt?: number }): CancelObservation {
  const entry: CancelObservation = { ...input, requestedAt: input.requestedAt ?? Date.now() };
  store.push(entry);
  if (store.length > MAX_OBSERVATIONS) store.splice(0, store.length - MAX_OBSERVATIONS);
  return entry;
}

function percentile(sorted: number[], ratio: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
}

export function snapshotCancellations(limit = 50): CancelObservationSnapshot {
  const accepted = store.filter((item) => item.outcome === 'accepted').length;
  const durations = store.map((item) => item.ackMs).sort((a, b) => a - b);
  const avg = durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : 0;
  return {
    total: store.length,
    accepted,
    rejected: store.length - accepted,
    avgAckMs: avg,
    p95AckMs: percentile(durations, 0.95),
    recent: store.slice(-Math.max(1, Math.min(limit, MAX_OBSERVATIONS))).reverse(),
  };
}

export function resetCancelObservations(): void {
  store.length = 0;
}

/** 把一次取消调用的结果与耗时记入观测，然后返回原结果或继续抛出原错误。 */
export function observeCancellation<T>(meta: { runId: string; tenantId?: string; resumable: boolean; startedAt: number }, run: () => T): T {
  try {
    const result = run();
    const status = (result as { status?: unknown } | null)?.status;
    recordCancellation({
      runId: meta.runId,
      tenantId: meta.tenantId,
      resumable: meta.resumable,
      outcome: 'accepted',
      status: typeof status === 'string' ? status : undefined,
      ackMs: Date.now() - meta.startedAt,
    });
    return result;
  } catch (error) {
    recordCancellation({
      runId: meta.runId,
      tenantId: meta.tenantId,
      resumable: meta.resumable,
      outcome: 'rejected',
      ackMs: Date.now() - meta.startedAt,
      errorCode: (error as { code?: string } | null)?.code ?? 'CANCEL_FAILED',
    });
    throw error;
  }
}
