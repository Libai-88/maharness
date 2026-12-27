// server/http/audit-actions.ts —— 记录不携带密钥材料的管理动作审计（只留对象/结果摘要）。
export function auditSecurityAction(
  store:
    | {
        appendAuthorizationAudit: (entry: {
          outcome: 'granted' | 'denied' | 'connected' | 'disconnected';
          subject: string;
          capability: string;
          object: string;
          reason: string | null;
        }) => void;
      }
    | undefined,
  input: { capability: string; object: string; reason?: string | null; subject?: string },
): void {
  try {
    store?.appendAuthorizationAudit({
      outcome: 'granted',
      subject: input.subject ?? 'user-api',
      capability: input.capability,
      object: input.object,
      reason: input.reason ?? null,
    });
  } catch (error) {
    console.error('[security-audit] 管理动作审计写入失败:', error);
  }
}
