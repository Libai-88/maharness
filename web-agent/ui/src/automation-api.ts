import { api } from './api';
import { authHeaders } from './http';
import type { AutomationDeliveryReceiptWire, AutomationDeliveryViewWire, RiskPolicyHint } from './generated/contracts';
import type { WorkbenchAutomation } from './workbench-api';
import type { AutomationAlert, AutomationAlertPolicy, AutomationAlertsResponse } from './automation-alerts-types';
import type {
  AutomationExportFile,
  AutomationImportPlan,
  AutomationImportRequest,
  AutomationImportResult,
} from './automation-import-types';

export type AutomationOverlapPolicy = 'skip' | 'queue';

export type AutomationTrigger =
  | { type: 'manual' }
  | { type: 'once'; at: number }
  | {
      type: 'schedule';
      recurrence: 'daily' | 'weekdays' | 'weekly' | 'monthly';
      time: string;
      timeZone: string;
      dayOfWeek?: number;
      dayOfMonth?: number;
    }
  | { type: 'file'; path: string }
  | { type: 'url'; url: string };

export interface AutomationRetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  backoffMultiplier: number;
}

export interface AutomationOccurrence {
  id: string;
  automationId: string;
  occurrenceKey: string;
  dueAt: number;
  state: 'queued' | 'running' | 'retrying' | 'completed' | 'failed' | 'cancelled' | 'skipped';
  reason?: string;
  runId?: string;
  attempts?: number;
  nextRetryAt?: number;
  updatedAt: number;
  run?: { status: string; sessionId: string; answer?: string; error?: string };
  runMissing?: boolean;
  delivery?: AutomationDeliveryReceiptWire;
}

export type AutomationRunSummary = AutomationOccurrence;

export interface Automation extends WorkbenchAutomation {
  workspace: string;
  createdBy: 'user' | 'agent';
  materials: { id: string; version: string }[];
  trigger: AutomationTrigger;
  deliveryPolicy?: string;
  retryPolicy?: AutomationRetryPolicy;
  misfireGraceMs?: number;
  overlapPolicy?: AutomationOverlapPolicy;
  /** 服务端生成的确定性风险提示（只提示与建议验证，不阻断创建/确认）。 */
  riskHint?: RiskPolicyHint;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationCreateInput {
  name: string;
  prompt: string;
  trigger: AutomationTrigger;
  deliveryPolicy?: string;
  retryPolicy?: AutomationRetryPolicy;
  misfireGraceMs?: number;
  overlapPolicy?: AutomationOverlapPolicy;
}

function exportFilename(disposition: string): string {
  const match = /filename="([^"]+)"/.exec(disposition);
  return match?.[1] ?? `maharness-automations-${new Date().toISOString().slice(0, 10)}.json`;
}

async function exportFile(ids?: string[]): Promise<AutomationExportFile> {
  const query = ids?.length ? `?ids=${encodeURIComponent(ids.join(','))}` : '';
  const res = await fetch(`/api/automations/export${query}`, { headers: authHeaders('GET') });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw Object.assign(new Error(body?.error ?? `HTTP ${res.status}`), { code: body?.code });
  }
  return {
    filename: exportFilename(res.headers.get('content-disposition') ?? ''),
    content: await res.text(),
    contentType: res.headers.get('content-type') ?? 'application/json',
  };
}

export const automationApi = {
  list: () =>
    api<{ automations: Automation[]; occurrences: AutomationOccurrence[]; deliveries?: AutomationDeliveryViewWire[] }>('/api/automations'),
  create: (input: AutomationCreateInput) =>
    api<{ automation: Automation }>('/api/automations', { method: 'POST', body: JSON.stringify(input) }),
  update: (id: string, revision: number, patch: Partial<AutomationCreateInput>) =>
    api<{ automation: Automation }>(`/api/automations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ revision, patch }),
    }),
  confirm: (id: string, revision: number) =>
    api<{ automation: Automation }>(`/api/automations/${encodeURIComponent(id)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    }),
  pause: (id: string, revision: number) =>
    api<{ automation: Automation }>(`/api/automations/${encodeURIComponent(id)}/pause`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    }),
  resume: (id: string, revision: number) =>
    api<{ automation: Automation }>(`/api/automations/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    }),
  run: (id: string, revision: number) =>
    api<{ occurrence: AutomationOccurrence }>(`/api/automations/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    }),
  cancelRun: (id: string, runId: string) =>
    api<{ occurrence: AutomationOccurrence; run: { status: string } }>(
      `/api/automations/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/cancel`,
      { method: 'POST' },
    ),
  cancel: (id: string, revision: number) =>
    api<{ automation: Automation }>(`/api/automations/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ revision }) }),
  markDeliveryRead: (id: string, receiptId: string) =>
    api<{ delivery: AutomationDeliveryViewWire }>(
      `/api/automations/${encodeURIComponent(id)}/deliveries/${encodeURIComponent(receiptId)}/read`,
      { method: 'POST' },
    ),
  listAlerts: (status: 'all' | 'active' | 'resolved' = 'all', limit = 100) =>
    api<AutomationAlertsResponse>(`/api/automations/alerts?status=${status}&limit=${limit}`),
  ackAlert: (id: string) => api<{ alert: AutomationAlert }>(`/api/automations/alerts/${encodeURIComponent(id)}/ack`, { method: 'POST' }),
  resolveAlert: (id: string, note?: string) =>
    api<{ alert: AutomationAlert }>(`/api/automations/alerts/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify(note?.trim() ? { note: note.trim() } : {}),
    }),
  updateAlertPolicy: (criticalThreshold: number) =>
    api<{ policy: AutomationAlertPolicy }>('/api/automations/alerts/policy', {
      method: 'PUT',
      body: JSON.stringify({ criticalThreshold }),
    }),
  exportAutomations: (ids?: string[]) => exportFile(ids),
  previewAutomationImport: (input: AutomationImportRequest) =>
    api<AutomationImportPlan>('/api/automations/import/preview', { method: 'POST', body: JSON.stringify(input) }),
  importAutomations: (input: AutomationImportRequest) =>
    api<AutomationImportResult>('/api/automations/import', { method: 'POST', body: JSON.stringify(input) }),
};
