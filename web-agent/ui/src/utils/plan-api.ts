import { api } from '../http';
import type { PlanState, StepStatus } from '../types';

export interface PlanStepInput {
  id?: string;
  title: string;
  status?: StepStatus;
  note?: string;
}

export const planGovApi = {
  get: (sessionId: string) => api<{ plan: PlanState | null }>(`/api/plugins/goal-plan/plan?sessionId=${encodeURIComponent(sessionId)}`),
  update: (sessionId: string, input: { expectedRevision?: number; objective?: string; steps: PlanStepInput[]; reason?: string }) =>
    api<{ ok: boolean; plan: PlanState }>(`/api/plugins/goal-plan/plan?sessionId=${encodeURIComponent(sessionId)}`, {
      method: 'PUT',
      body: JSON.stringify({ sessionId, ...input }),
    }),
  reorder: (sessionId: string, order: string[], expectedRevision?: number) =>
    api<{ ok: boolean; plan: PlanState }>(`/api/plugins/goal-plan/plan/reorder?sessionId=${encodeURIComponent(sessionId)}`, {
      method: 'POST',
      body: JSON.stringify({ sessionId, order, expectedRevision }),
    }),
  cancel: (sessionId: string, reason: string, expectedRevision?: number) =>
    api<{ ok: boolean; plan: PlanState }>(`/api/plugins/goal-plan/plan/cancel?sessionId=${encodeURIComponent(sessionId)}`, {
      method: 'POST',
      body: JSON.stringify({ sessionId, reason, expectedRevision }),
    }),
};
