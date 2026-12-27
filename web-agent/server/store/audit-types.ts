// server/store/audit-types.ts —— 授权审计的存储层类型（独立文件，避免 db-schema 导出数超基线）。
export type AuthorizationAuditOutcome = 'granted' | 'denied' | 'connected' | 'disconnected';

export interface AuthorizationAuditRow {
  id: number;
  occurredAt: number;
  outcome: AuthorizationAuditOutcome;
  subject: string;
  capability: string;
  object: string;
  reason: string | null;
}

export interface AuthorizationAuditQuery {
  q?: string;
  outcome?: AuthorizationAuditOutcome;
  subject?: string;
  capability?: string;
  from?: number;
  to?: number;
  limit?: number;
  offset?: number;
}

export interface AuthorizationAuditPage {
  events: AuthorizationAuditRow[];
  total: number;
  limit: number;
  offset: number;
}

export interface AuthorizationAuditStats {
  total: number;
  last24h: number;
  lastAt: number | null;
  byOutcome: Record<AuthorizationAuditOutcome, number>;
  capabilities: string[];
}
