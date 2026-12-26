export type ExternalAgentMode = 'read' | 'review' | 'write';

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
  /** 写模式在隔离 worktree 中产生的变更；由 apply_external_changes 在用户确认后应用。 */
  change?: import('./change-types').ExternalAgentChange;
}

export interface ExternalAgentAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly protocol: 'jsonl';
  readonly timeoutMs: number;
  /** 仅显式 allowWrite=true 的配置才允许写模式（在隔离 worktree 中执行）。 */
  readonly allowWrite: boolean;
  run(request: ExternalAgentRunRequest): Promise<ExternalAgentResult>;
}

export interface ExternalAgentConfig {
  id: string;
  displayName?: string;
  enabled?: boolean;
  allowWrite?: boolean;
  command: string;
  args?: string[];
  timeoutMs?: number;
}
