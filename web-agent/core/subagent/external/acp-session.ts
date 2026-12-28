// core/subagent/external/acp-session.ts —— ACP 会话协议状态机与纯工具函数。
// 负责权限 outcome 选择、session/update 流式聚合、usage 合并、会话握手（initialize → session/load|new）
// 与 session/prompt 结果解释；进程生命周期由 acp-child-runtime.ts 管理。
import { AcpRpcError, type AcpTransport } from './acp-protocol';
import { failedEngineResult, parseEngineUsage } from './local-engine-result';
import { parseRetryAfterMs } from './local-engine-utils';
import type { ExternalAgentMode, ExternalAgentResult, ExternalAgentRunRequest, ExternalAgentUsage } from './types';

const ACP_PROTOCOL_VERSION = 1;
const MAX_ANSWER = 256 * 1024;
const VALID_STOP_REASONS = new Set(['end_turn', 'max_tokens', 'max_turn_requests']);

export interface AcpSessionState {
  sessionId?: string;
  chunks: string[];
  usage?: ExternalAgentUsage;
  costStatus: 'reported' | 'unknown';
  lastUpdateKind?: string;
}

export interface AcpAttemptContext {
  request: ExternalAgentRunRequest;
  started: number;
  signal: AbortSignal;
  isTimedOut: () => boolean;
  queueWaitMs: number;
  previousSessionId?: string;
}

interface OptionChoice {
  optionId: string;
  kind: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** 根据引擎权限与运行模式选择代理请求的权限 outcome；见 ACP session/request_permission 契约。 */
export function selectPermissionOutcome(
  params: unknown,
  mode: ExternalAgentMode,
  allowWrite: boolean,
): { outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } } {
  const record = asRecord(params);
  const rawOptions = Array.isArray(record.options) ? record.options : [];
  const options = rawOptions
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      optionId: typeof item.optionId === 'string' ? item.optionId : '',
      kind: typeof item.kind === 'string' ? item.kind : '',
    }))
    .filter((item): item is OptionChoice => item.optionId.length > 0);
  const pick = (kind: string) => options.find((option) => option.kind === kind);
  const allowed = mode === 'write' && allowWrite;
  const chosen = allowed ? (pick('allow_once') ?? pick('allow_always')) : (pick('reject_once') ?? pick('reject_always'));
  return chosen ? { outcome: { outcome: 'selected', optionId: chosen.optionId } } : { outcome: { outcome: 'cancelled' } };
}

function mergeUsage(current: ExternalAgentUsage | undefined, next: ExternalAgentUsage): ExternalAgentUsage {
  return {
    ...(current ?? {}),
    ...(next.inputTokens !== undefined ? { inputTokens: next.inputTokens } : {}),
    ...(next.outputTokens !== undefined ? { outputTokens: next.outputTokens } : {}),
    ...(next.totalTokens !== undefined ? { totalTokens: next.totalTokens } : {}),
    ...(next.costUsd !== undefined ? { costUsd: next.costUsd } : {}),
  };
}

function recordUsage(state: AcpSessionState, value: unknown): void {
  const parsed = parseEngineUsage(value);
  if (!parsed.usage) return;
  state.usage = mergeUsage(state.usage, parsed.usage);
  if (parsed.costStatus === 'reported') state.costStatus = 'reported';
}

/** 吸收一条 session/update 通知：只收集 agent_message_chunk 文本与 usage，忽略 thought/tool 更新。 */
export function absorbUpdate(state: AcpSessionState, params: unknown): void {
  const record = asRecord(params);
  if (state.sessionId && typeof record.sessionId === 'string' && record.sessionId !== state.sessionId) return;
  const item = asRecord(record.update);
  if (!record.update || !item.sessionUpdate) return;
  if (typeof item.sessionUpdate === 'string') state.lastUpdateKind = item.sessionUpdate;
  if (item.sessionUpdate === 'agent_message_chunk') {
    const block = asRecord(item.content);
    if (block.type === 'text' && typeof block.text === 'string') {
      const current = state.chunks.join('');
      if (current.length < MAX_ANSWER) state.chunks.push(block.text.slice(0, MAX_ANSWER - current.length));
    }
  }
  recordUsage(state, item.usage);
  recordUsage(state, asRecord(item._meta).usage);
}

function rpcErrorDetail(error: unknown): string {
  if (error instanceof AcpRpcError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

export function rpcErrorResult(error: unknown, started: number, queueWaitMs: number): ExternalAgentResult {
  const message = rpcErrorDetail(error);
  const durationMs = Date.now() - started;
  if (error instanceof AcpRpcError && error.kind === 'timeout') {
    return failedEngineResult('timeout', `ACP 代理执行超时：${message}`, durationMs, { queueWaitMs });
  }
  if (/\b429\b|rate[\s_-]?limit|too many requests|quota exceeded/i.test(message)) {
    const retryAfterMs = parseRetryAfterMs(message);
    return failedEngineResult('rate_limited', `ACP 代理限流：${message}`, durationMs, {
      queueWaitMs,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }
  return failedEngineResult('invalid_output', `ACP 协议错误：${message}`, durationMs, { queueWaitMs });
}

async function openAcpSession(
  transport: AcpTransport,
  state: AcpSessionState,
  request: ExternalAgentRunRequest,
  previousSessionId: string | undefined,
  remaining: () => number,
): Promise<void> {
  const initialized = await transport.request(
    'initialize',
    {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'maharness', title: 'Maharness', version: '1.0.0' },
    },
    Math.min(10_000, remaining()),
  );
  const agentCapabilities = asRecord(asRecord(initialized).agentCapabilities);
  if (previousSessionId && agentCapabilities.loadSession === true) {
    await transport.request('session/load', { sessionId: previousSessionId, cwd: request.workspace, mcpServers: [] }, remaining());
    state.sessionId = previousSessionId;
    return;
  }
  const created = await transport.request('session/new', { cwd: request.workspace, mcpServers: [] }, remaining());
  const createdId = asRecord(created).sessionId;
  if (typeof createdId !== 'string' || !createdId) throw new AcpRpcError('rpc', 'session/new 未返回 sessionId', -32602);
  state.sessionId = createdId;
}

function interpretPromptResult(
  state: AcpSessionState,
  promptResult: unknown,
  timedOut: boolean,
  durationMs: number,
  queueWaitMs: number,
): ExternalAgentResult {
  const record = asRecord(promptResult);
  recordUsage(state, record.usage);
  recordUsage(state, asRecord(record._meta).usage);
  if (timedOut) return failedEngineResult('timeout', '外部代理执行超时', durationMs, { queueWaitMs });
  const stopReason = typeof record.stopReason === 'string' ? record.stopReason : '';
  if (stopReason === 'cancelled') {
    return failedEngineResult('cancelled', 'ACP 代理已取消', durationMs, { cancelled: true, queueWaitMs, exitCode: 0 });
  }
  if (stopReason === 'refusal') {
    return failedEngineResult('invalid_output', 'ACP 代理拒绝执行该请求', durationMs, { queueWaitMs, exitCode: 0 });
  }
  if (!VALID_STOP_REASONS.has(stopReason)) {
    return failedEngineResult('invalid_output', `ACP 返回未知 stopReason：${stopReason || '缺失'}`, durationMs, {
      queueWaitMs,
      exitCode: 0,
    });
  }
  const answer = state.chunks.join('').trim();
  if (!answer) return failedEngineResult('invalid_output', 'ACP 会话未返回文本内容', durationMs, { queueWaitMs, exitCode: 0 });
  return {
    ok: true,
    answer,
    exitCode: 0,
    ...(state.sessionId ? { externalSessionId: state.sessionId } : {}),
    ...(state.usage ? { usage: state.usage } : {}),
    costStatus: state.costStatus,
    durationMs,
    cancelled: false,
    queueWaitMs,
  };
}

export async function runAcpConversation(
  transport: AcpTransport,
  state: AcpSessionState,
  context: AcpAttemptContext,
  previousSessionId: string | undefined,
  maxTimeoutMs: number,
): Promise<ExternalAgentResult> {
  const { request, started, isTimedOut, queueWaitMs } = context;
  const deadline = started + Math.max(1, Math.min(request.timeoutMs ?? maxTimeoutMs, maxTimeoutMs));
  const remaining = () => Math.max(100, deadline - Date.now());
  await openAcpSession(transport, state, request, previousSessionId, remaining);
  const promptResult = await transport.request(
    'session/prompt',
    { sessionId: state.sessionId, prompt: [{ type: 'text', text: request.objective }] },
    remaining(),
  );
  return interpretPromptResult(state, promptResult, isTimedOut(), Date.now() - started, queueWaitMs);
}
