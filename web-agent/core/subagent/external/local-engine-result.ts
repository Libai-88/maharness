// core/subagent/external/local-engine-result.ts —— 本地引擎结果与 usage 归一化的共享纯函数。
import type { ExternalAgentFailure, ExternalAgentResult, ExternalAgentUsage } from './types';

const INPUT_TOKEN_KEYS = ['inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens'];
const OUTPUT_TOKEN_KEYS = ['outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens'];
const COST_KEYS = ['costUsd', 'cost_usd', 'totalCostUsd'];

function pickNumber(raw: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

export function parseEngineUsage(
  value: unknown,
  opts: { deriveTotalTokens?: boolean } = {},
): { usage?: ExternalAgentUsage; costStatus: 'reported' | 'unknown' } {
  if (!value || typeof value !== 'object') return { costStatus: 'unknown' };
  const raw = value as Record<string, unknown>;
  const inputTokens = pickNumber(raw, INPUT_TOKEN_KEYS);
  const outputTokens = pickNumber(raw, OUTPUT_TOKEN_KEYS);
  const costUsd = pickNumber(raw, COST_KEYS);
  if (inputTokens === undefined && outputTokens === undefined && costUsd === undefined) return { costStatus: 'unknown' };
  const usage: ExternalAgentUsage = {};
  if (inputTokens !== undefined) usage.inputTokens = inputTokens;
  if (outputTokens !== undefined) usage.outputTokens = outputTokens;
  if (opts.deriveTotalTokens !== false && inputTokens !== undefined && outputTokens !== undefined) {
    usage.totalTokens = inputTokens + outputTokens;
  }
  if (costUsd !== undefined) usage.costUsd = costUsd;
  return { usage, costStatus: costUsd === undefined ? 'unknown' : 'reported' };
}

export interface FailureExtra {
  exitCode?: number | null;
  cancelled?: boolean;
  queueWaitMs?: number;
  retryAfterMs?: number;
}

export function failedEngineResult(
  failure: ExternalAgentFailure,
  error: string,
  durationMs: number,
  extra: FailureExtra = {},
): ExternalAgentResult {
  return {
    ok: false,
    failure,
    error,
    costStatus: 'unknown',
    durationMs,
    cancelled: extra.cancelled ?? false,
    ...(extra.exitCode !== undefined ? { exitCode: extra.exitCode } : {}),
    ...(extra.queueWaitMs !== undefined ? { queueWaitMs: extra.queueWaitMs } : {}),
    ...(extra.retryAfterMs !== undefined ? { retryAfterMs: extra.retryAfterMs } : {}),
  };
}
