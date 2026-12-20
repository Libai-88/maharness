export type AutomationDeliveryPolicy = 'inherit' | 'report' | 'conditional';
export type AutomationDeliveryState = 'pending' | 'quiet' | 'report' | 'attention';

export interface AutomationDeliveryProposal {
  intent: 'quiet' | 'report';
  reason?: string;
}

export interface AutomationDeliveryReceipt {
  id: string;
  tenantId: string;
  automationId: string;
  occurrenceId: string;
  runId: string;
  generation: number;
  policy: string;
  state: AutomationDeliveryState;
  reason?: string;
  decidedBy: 'rule' | 'model' | 'user';
  proposal?: AutomationDeliveryProposal;
  decisionUsage?: unknown;
  createdAt: number;
  updatedAt: number;
  readAt?: number;
}

export interface AutomationDeliveryView extends AutomationDeliveryReceipt {
  automationName: string;
  sessionId?: string;
  answerPreview?: string;
  unread: boolean;
}

export function normalizeDeliveryPolicy(value: unknown): string {
  if (typeof value !== 'string') return 'inherit';
  const policy = value.trim();
  return policy ? policy.slice(0, 64) : 'inherit';
}
