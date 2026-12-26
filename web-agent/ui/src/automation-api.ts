import { api } from './api';
import type { AutomationDeliveryReceiptWire, AutomationDeliveryViewWire, RiskPolicyHint } from './generated/contracts';
import type { WorkbenchAutomation } from './workbench-api';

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
  state: 'running' | 'retrying' | 'completed' | 'failed' | 'cancelled' | 'skipped';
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
};
