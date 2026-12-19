export type FinishReason = 'stop' | 'tool_calls' | 'length' | 'blocked' | 'unknown';

const FINISH_REASON_ALIASES: Record<string, FinishReason> = {
  stop: 'stop',
  STOP: 'stop',
  end_turn: 'stop',
  stop_sequence: 'stop',
  tool_calls: 'tool_calls',
  function_call: 'tool_calls',
  tool_use: 'tool_calls',
  length: 'length',
  max_tokens: 'length',
  MAX_TOKENS: 'length',
  content_filter: 'blocked',
  refusal: 'blocked',
  SAFETY: 'blocked',
  RECITATION: 'blocked',
  BLOCKLIST: 'blocked',
  PROHIBITED_CONTENT: 'blocked',
  SPII: 'blocked',
};

export function normalizeFinishReason(reason: unknown): FinishReason {
  return typeof reason === 'string' ? (FINISH_REASON_ALIASES[reason] ?? 'unknown') : 'unknown';
}

export class ModelResponseError extends Error {
  constructor(
    readonly code: 'REQUEST_TIMEOUT' | 'STREAM_INTERRUPTED' | 'OUTPUT_BLOCKED',
    message: string,
  ) {
    super(message);
    this.name = 'ModelResponseError';
  }
}
