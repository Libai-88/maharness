/**
 * 重启后的审批闭环：审批板是内存态，进程重启后未决审批不再有等待者。
 * 先把它们审计为 expired:restart，再对有 checkpoint 的会话排一次 resume。
 */

export interface OrphanedApproval {
  id: string;
  sessionId: string;
  tenantId: string;
}

export interface ApprovalRecoveryStore {
  expireOrphanedApprovalRequests(now?: number): OrphanedApproval[];
  loadCheckpoint(sessionId: string): unknown;
}

export interface ApprovalRecoveryScheduler {
  list(tenantId?: string): { sessionId: string; state: string }[];
  schedule(input: { sessionId: string; tenantId: string; dueAt: number }): unknown;
}

type ApprovalDecision = 'approved' | 'rejected' | 'expired' | 'withdrawn';

export interface ApprovalAuditApproval {
  id: string;
  name: string;
  summary: string;
  args?: unknown;
  sessionId?: string;
  createdAt: number;
  expiresAt: number;
}

export interface ApprovalAuditStore {
  getSession(id: string): { tenantId?: string } | undefined;
  saveApprovalRequest(input: {
    id: string;
    sessionId?: string;
    tenantId: string;
    name: string;
    summary: string;
    args?: unknown;
    createdAt: number;
    expiresAt: number;
  }): void;
  decideApprovalRequest(id: string, decision: ApprovalDecision, reason?: string): void;
}

interface ApprovalAuditBus {
  on(pattern: string, listener: (event: { data?: unknown }) => void): () => void;
}

function recordApproval(store: ApprovalAuditStore, approval: ApprovalAuditApproval): void {
  const session = approval.sessionId ? store.getSession(approval.sessionId) : undefined;
  store.saveApprovalRequest({
    id: approval.id,
    ...(approval.sessionId ? { sessionId: approval.sessionId } : {}),
    tenantId: session?.tenantId ?? 'default',
    name: approval.name,
    summary: approval.summary,
    args: approval.args,
    createdAt: approval.createdAt,
    expiresAt: approval.expiresAt,
  });
}

function decideApproval(store: ApprovalAuditStore, id: string, approved: boolean, reason: 'user' | 'timeout' | 'withdrawn'): void {
  const decision = reason === 'withdrawn' ? 'withdrawn' : reason === 'timeout' ? 'expired' : approved ? 'approved' : 'rejected';
  store.decideApprovalRequest(id, decision, reason);
}

/**
 * 审批审计走事件总线：对话插件把钩子挂在自己的审批板上并发事件，宿主只订阅总线。
 * 不把审计方法塞进 ChatAdminPort，也不直接 import core/chat（会拿到源码目录另一份模块）。
 */
export function installApprovalAudit(bus: ApprovalAuditBus, store: ApprovalAuditStore): () => void {
  const offs = [
    bus.on('chat.approval.register', (event) => recordApproval(store, event.data as ApprovalAuditApproval)),
    bus.on('chat.approval.resolve', (event) => {
      const data = event.data as { id: string; approved: boolean; reason: 'user' | 'timeout' | 'withdrawn' };
      decideApproval(store, data.id, data.approved, data.reason);
    }),
    bus.on('chat.approval.withdraw', (event) => {
      store.decideApprovalRequest((event.data as { id: string }).id, 'withdrawn', 'withdrawn');
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}

export function recoverOrphanedApprovals(
  store: ApprovalRecoveryStore,
  scheduler: ApprovalRecoveryScheduler | undefined,
  now = Date.now(),
): { orphaned: number; resumed: number } {
  const rows = store.expireOrphanedApprovalRequests(now);
  if (!rows.length) return { orphaned: 0, resumed: 0 };
  const sessions = new Map<string, { sessionId: string; tenantId: string }>();
  for (const row of rows) {
    sessions.set(`${row.tenantId}\u0000${row.sessionId}`, { sessionId: row.sessionId, tenantId: row.tenantId });
  }
  let resumed = 0;
  if (scheduler) {
    for (const item of sessions.values()) {
      if (!store.loadCheckpoint(item.sessionId)) continue;
      const queued = scheduler
        .list(item.tenantId)
        .some((job) => job.sessionId === item.sessionId && (job.state === 'pending' || job.state === 'running'));
      if (queued) continue;
      scheduler.schedule({ sessionId: item.sessionId, tenantId: item.tenantId, dueAt: now + 1_000 });
      resumed++;
    }
  }
  return { orphaned: rows.length, resumed };
}
