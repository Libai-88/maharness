/** 按会话/运行过滤挂起审批，并对唯一 sessionId 至多查一次租户归属，避免全量扫描会话表。 */
export function pendingApprovalsForTenant<T extends { id: string; sessionId?: string; runId?: string; expiresAt: number }>(
  all: readonly T[],
  opts: {
    sessionId?: string;
    runId?: string;
    tenantId: string;
    lookup: (sessionId: string, tenantId: string) => unknown;
    issueToken: (approval: T) => string;
  },
): Array<T & { approvalToken: string }> {
  const tenantChecks = new Map<string, boolean>();
  const belongsToTenant = (sessionId?: string): boolean => {
    if (!sessionId) return true;
    const cached = tenantChecks.get(sessionId);
    if (cached !== undefined) return cached;
    const allowed = Boolean(opts.lookup(sessionId, opts.tenantId));
    tenantChecks.set(sessionId, allowed);
    return allowed;
  };
  return all
    .filter(
      (approval) =>
        (!opts.sessionId || approval.sessionId === opts.sessionId) &&
        belongsToTenant(approval.sessionId) &&
        (!opts.runId || approval.runId === opts.runId),
    )
    .map((approval) => ({
      ...approval,
      // A6-1：本次挂起的回答凭据（一次性）。前端接线 = 存下它并在 POST 里回带。
      approvalToken: opts.issueToken(approval),
    }));
}
