export type AutomationAlertStatus = 'open' | 'acknowledged' | 'resolved';
export type AutomationAlertSeverity = 'warning' | 'critical';

export interface AutomationAlert {
  id: string;
  tenantId?: string;
  automationId: string;
  automationName: string;
  status: AutomationAlertStatus;
  severity: AutomationAlertSeverity;
  occurrenceCount: number;
  firstSeenAt: number;
  lastSeenAt: number;
  acknowledgedAt?: number;
  resolvedAt?: number;
  resolutionNote?: string;
  lastOccurrenceId?: string;
  lastRunId?: string;
  message: string;
}

export interface AutomationAlertPolicy {
  criticalThreshold: number;
  updatedAt?: number;
}

export interface AutomationAlertCounts {
  open: number;
  acknowledged: number;
  resolved: number;
  active: number;
  total: number;
}

export interface AutomationAlertsResponse {
  alerts: AutomationAlert[];
  counts: AutomationAlertCounts;
  policy: AutomationAlertPolicy;
}
