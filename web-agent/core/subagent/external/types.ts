export type ExternalAgentMode = 'read' | 'review';

export interface ExternalAgentUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface ExternalAgentRunRequest {
  objective: string;
  mode: ExternalAgentMode;
  workspace: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ExternalAgentResult {
  ok: boolean;
  answer?: string;
  failure?: 'timeout' | 'cancelled' | 'spawn_error' | 'nonzero_exit' | 'invalid_output';
  error?: string;
  exitCode?: number | null;
  externalSessionId?: string;
  usage?: ExternalAgentUsage;
  costStatus: 'reported' | 'unknown';
  durationMs: number;
  cancelled: boolean;
}

export interface ExternalAgentAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly protocol: 'jsonl';
  readonly timeoutMs: number;
  run(request: ExternalAgentRunRequest): Promise<ExternalAgentResult>;
}

export interface ExternalAgentConfig {
  id: string;
  displayName?: string;
  enabled?: boolean;
  command: string;
  args?: string[];
  timeoutMs?: number;
}
