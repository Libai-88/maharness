import { currentPlanForSession } from '../../../core/goal-plan';

export interface GoalPlanSnapshot {
  objective: string;
  steps: Array<{ title: string; status: string; note?: string; blockedReason?: string }>;
  workItems?: Array<{
    id: string;
    objective: string;
    dependsOn: string[];
    expectedArtifacts: string[];
    acceptance: string[];
    evidenceRefs: string[];
  }>;
  current: number;
  completed: boolean;
}

/** Server adapter for the goal-plan plugin; routes/services receive only this shape. */
export function currentPlan(tenantId: string, sessionId: string): GoalPlanSnapshot | undefined {
  return currentPlanForSession(tenantId, sessionId);
}
