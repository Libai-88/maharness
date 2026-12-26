export class AutomationError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AutomationError';
  }
}

const FAILURE_HINTS: Record<string, string> = {
  INVALID_TRIGGER:
    'Use one of: {type:"once",at:"ISO-8601"}; {type:"schedule",recurrence:"daily|weekdays|weekly|monthly",time:"HH:mm",timeZone:"IANA"}; {type:"file",path:"workspace/relative/path"}; {type:"url",url:"https://..."}; or {type:"manual"}.',
  INVALID_AUTOMATION: 'Provide a non-empty name (1-120 chars) and prompt (1-20000 chars).',
  INVALID_MATERIALS: 'Attach at most 10 items with {id,version} from the current workspace.',
  INVALID_BUDGET: 'Use a non-negative numeric budgetUsd.',
  INVALID_RETRY_POLICY: 'Use retryPolicy {maxAttempts:1-5, backoffMs:0-3600000, backoffMultiplier:1-10}.',
  INVALID_MISFIRE_GRACE: 'Use misfireGraceMs between 0 and 604800000 (0 disables catch-up).',
  PROVIDER_UNAVAILABLE: 'Use an enabled provider id or omit providerId to use the current provider.',
  AUTOMATION_VERSION_CONFLICT: 'Call automation_get, then retry with the returned revision.',
  AUTOMATION_NEEDS_CONFIRMATION: 'The user must confirm this automation in the Automation page before it can run.',
  AUTOMATION_NOT_ACTIVE: 'Confirm or resume the automation before running it now.',
  AUTOMATION_NOT_FOUND: 'Call automation_list to find the current automation id.',
};

const RETRYABLE_CODES = [
  'INVALID_TRIGGER',
  'INVALID_AUTOMATION',
  'INVALID_MATERIALS',
  'INVALID_BUDGET',
  'INVALID_RETRY_POLICY',
  'INVALID_MISFIRE_GRACE',
  'PROVIDER_UNAVAILABLE',
  'AUTOMATION_VERSION_CONFLICT',
  'AUTOMATION_NEEDS_CONFIRMATION',
  'AUTOMATION_NOT_ACTIVE',
  'AUTOMATION_NOT_FOUND',
];

export function automationFailure(error: unknown): {
  ok: false;
  error: string;
  data: { hint: string };
  failure: { code: string; retryable: boolean; outcome: 'not_started' };
} {
  const code = error instanceof AutomationError ? error.code : 'AUTOMATION_ERROR';
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    data: { hint: FAILURE_HINTS[code] ?? 'Read the current state with the matching automation_* read tool before retrying.' },
    failure: { code, retryable: RETRYABLE_CODES.includes(code), outcome: 'not_started' },
  };
}
