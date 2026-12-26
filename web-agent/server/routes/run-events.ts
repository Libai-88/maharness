import type { Request, Response } from 'express';
import type { RunService } from '../run-service';
import { RunError } from '../run-service';
import { RUN_TERMINAL, type RunEvent, type RunRecord } from '../../kernel/run';
import type { RouteDeps } from './shared';
import { getChatRuntime } from './shared';
import { approvalTokens } from './approvals';

const BATCH = 100;

function parseCursor(req: Request): number {
  const rawCursor = req.get('Last-Event-ID') ?? req.query.after ?? '0';
  const cursor = Number(rawCursor);
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new RunError(400, 'INVALID_CURSOR', '事件游标无效');
  return cursor;
}

type ApprovalSnapshot = () => ReturnType<NonNullable<ReturnType<typeof getChatRuntime>>['listApprovals']>;

/** 审批事件补上 active / expiresAt / approvalToken；卡片事件补 active / cardToken；其余原样返回。 */
function eventPayload(event: RunEvent, run: RunRecord, approvals: ApprovalSnapshot, issueCardToken: (id: string) => string | undefined) {
  if (event.type === 'card_required') {
    const data = event.data as { cardId?: string };
    const token = typeof data.cardId === 'string' ? issueCardToken(data.cardId) : undefined;
    return {
      ...data,
      runId: run.id,
      ...(run.parentId ? { parentRunId: run.parentId } : {}),
      active: Boolean(token),
      ...(token ? { cardToken: token } : {}),
    };
  }
  if (event.type !== 'approval_required') return event.data;
  const approval = approvals().find((item) => item.id === event.data.approvalId && item.sessionId === run.sessionId);
  if (!approval) return { ...event.data, active: false };
  return {
    ...event.data,
    runId: run.id,
    ...(run.parentId ? { parentRunId: run.parentId } : {}),
    ...(approval.approvalSource ? { approvalSource: approval.approvalSource } : {}),
    active: true,
    createdAt: approval.createdAt,
    expiresAt: approval.expiresAt,
    approvalToken: approvalTokens.issue(approval.id, run.sessionId, approval.expiresAt),
  };
}

interface DrainResult {
  cursor: number;
  blocked: boolean;
}

/** 有界批量写出事件；res.write 返回 false 只表示进入背压，该帧已被 Node 接收，游标必须前进。 */
function drainEvents(run: RunRecord, deps: RouteDeps, res: Response, after: number): DrainResult {
  let cursor = after;
  let cachedApprovals: ReturnType<ApprovalSnapshot> | undefined;
  const approvals: ApprovalSnapshot = () => {
    if (!cachedApprovals) cachedApprovals = getChatRuntime(deps.kernel)?.listApprovals() ?? [];
    return cachedApprovals;
  };
  const issueCardToken = (id: string) => deps.cards?.issueToken(id);
  for (;;) {
    const batch = deps.store.runs.events(run.id, cursor, BATCH);
    for (const event of batch) {
      const data = eventPayload(event, run, approvals, issueCardToken);
      const writable = res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(data)}\n\n`);
      cursor = event.seq;
      if (!writable) return { cursor, blocked: true };
    }
    if (batch.length < BATCH) return { cursor, blocked: false };
  }
}

export function streamRunEvents(req: Request, res: Response, run: RunRecord, deps: RouteDeps, service: RunService): void {
  let after = parseCursor(req);
  const shutdown = () => {
    cleanup();
    res.end();
  };
  if (deps.sseLimiter && !deps.sseLimiter.tryAcquire(res, shutdown)) {
    res.setHeader('Retry-After', '15');
    throw new RunError(429, 'SSE_CAPACITY', '事件订阅数已达上限');
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Maharness-Stream-Id': run.id,
  });
  res.write('retry: 2000\n\n');
  let disposed = false;
  const drain = () => {
    if (disposed || res.writableEnded || res.destroyed || res.writableNeedDrain) return;
    // Bounded batches and drain notifications keep slow readers from growing server memory.
    const result = drainEvents(run, deps, res, after);
    after = result.cursor;
    if (result.blocked) return;
    if (RUN_TERMINAL.has(service.get(run.id, run.tenantId).status)) res.end();
  };
  const unsubscribe = service.subscribe(run.id, drain);
  const heartbeat = setInterval(() => {
    if (!res.writableNeedDrain) res.write(': ping\n\n');
  }, 15_000);
  res.on('drain', drain);
  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    res.off('drain', drain);
    unsubscribe();
    clearInterval(heartbeat);
    deps.sseLimiter?.release(res);
  }
  res.once('close', cleanup);
  drain();
}
