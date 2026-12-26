import type { AgentEvent, RunSnapshot, SessionSnapshot, StartRunOptions } from './client';

export interface HeadlessClient {
  createSession(input: {
    model: string;
    provider: string;
    workspaceId?: string;
    agentMode?: 'minimal' | 'standard' | 'full';
  }): Promise<SessionSnapshot>;
  startRun(sessionId: string, message: string, options?: StartRunOptions): Promise<{ runId: string; run: RunSnapshot }>;
  getRun(runId: string): Promise<RunSnapshot>;
  events(runId: string, afterCursor?: number, signal?: AbortSignal): AsyncIterable<AgentEvent>;
  respondApproval?(approvalId: string, approved: boolean, approvalToken?: string): Promise<unknown>;
}

/** 审批请求的 typed 视图（由 SSE approval_required 事件投影，仅保留已下发字段）。 */
export interface ApprovalRequest {
  id: string;
  name?: string;
  summary?: string;
  approvalToken?: string;
  createdAt?: number;
  expiresAt?: number;
  runId?: string;
  parentRunId?: string;
  approvalSource?: 'subagent' | 'parallel';
}

export type ApprovalDecision = 'approve' | 'deny' | 'wait';

export interface HeadlessOptions {
  prompt: string;
  model: string;
  provider: string;
  sessionId?: string;
  workspaceId?: string;
  agentMode?: 'minimal' | 'standard' | 'full';
  requestKey?: string;
  maxTurns?: number;
  budgetUsd?: number;
  budgetTokens?: number;
  budgetPolicy?: 'advisory' | 'enforce';
  maxEvents?: number;
  signal?: AbortSignal;
  /** 提供后遇到 active 审批会调用它；返回 approve/deny 才回传服务端，返回 wait 保持非交互挂起语义。 */
  onApproval?: (request: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>;
  onEvent?: (event: AgentEvent) => void;
}

export interface HeadlessResult {
  sessionId: string;
  runId: string;
  status: string;
  eventCount: number;
  lastCursor: number;
  answer?: string;
  error?: string;
  pendingApprovals: ApprovalRequest[];
}

function optionalApprovalFields(data: Record<string, unknown>): Partial<ApprovalRequest> {
  const fields: Partial<ApprovalRequest> = {};
  if (typeof data.name === 'string') fields.name = data.name;
  if (typeof data.summary === 'string') fields.summary = data.summary;
  if (typeof data.approvalToken === 'string') fields.approvalToken = data.approvalToken;
  if (typeof data.createdAt === 'number') fields.createdAt = data.createdAt;
  if (typeof data.expiresAt === 'number') fields.expiresAt = data.expiresAt;
  if (typeof data.runId === 'string') fields.runId = data.runId;
  if (typeof data.parentRunId === 'string') fields.parentRunId = data.parentRunId;
  if (data.approvalSource === 'subagent' || data.approvalSource === 'parallel') fields.approvalSource = data.approvalSource;
  return fields;
}

function approvalOf(data: Record<string, unknown>): ApprovalRequest {
  return { id: String(data.approvalId ?? ''), ...optionalApprovalFields(data) };
}

function startOptionsOf(options: HeadlessOptions): StartRunOptions {
  return {
    ...(options.requestKey ? { requestKey: options.requestKey } : {}),
    ...(options.agentMode ? { agentMode: options.agentMode } : {}),
    ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
    ...(options.budgetUsd !== undefined ? { budgetUsd: options.budgetUsd } : {}),
    ...(options.budgetTokens !== undefined ? { budgetTokens: options.budgetTokens } : {}),
    ...(options.budgetPolicy ? { budgetPolicy: options.budgetPolicy } : {}),
  };
}

type ApprovalOutcome = 'approved' | 'denied' | 'wait';

/** 有 onApproval 回调时把决定回传服务端；未提供回调、回调抛错或回传失败都保持等待语义。 */
async function resolveApproval(
  client: HeadlessClient,
  approval: ApprovalRequest,
  onApproval: HeadlessOptions['onApproval'],
): Promise<ApprovalOutcome> {
  if (!onApproval || !client.respondApproval) return 'wait';
  let decision: ApprovalDecision;
  try {
    decision = await onApproval(approval);
  } catch {
    return 'wait';
  }
  if (decision !== 'approve' && decision !== 'deny') return 'wait';
  try {
    await client.respondApproval(approval.id, decision === 'approve', approval.approvalToken);
    return decision === 'approve' ? 'approved' : 'denied';
  } catch {
    return 'wait';
  }
}

/**
 * 运行任务并消费事件流：默认非交互（遇到 active 审批立即返回 waiting_approval，不自动批准）。
 * 提供 onApproval 时按 typed 审批回调回传决定，并继续消费后续事件；用户补充输入走 client.answerUserInput。
 */
export async function runHeadless(client: HeadlessClient, options: HeadlessOptions): Promise<HeadlessResult> {
  const session = options.sessionId
    ? { id: options.sessionId }
    : await client.createSession({
        model: options.model,
        provider: options.provider,
        ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
        ...(options.agentMode ? { agentMode: options.agentMode } : {}),
      });
  const started = await client.startRun(session.id, options.prompt, startOptionsOf(options));
  let eventCount = 0;
  let lastCursor = 0;
  const pendingApprovals: ApprovalRequest[] = [];
  let waitingApproval = false;
  const limit = options.maxEvents ?? 5000;
  for await (const event of client.events(started.runId, 0, options.signal)) {
    eventCount += 1;
    lastCursor = event.seq;
    options.onEvent?.(event);
    if (event.type === 'approval_required' && event.data.active !== false) {
      const approval = approvalOf(event.data);
      const outcome = await resolveApproval(client, approval, options.onApproval);
      if (outcome === 'approved' || outcome === 'denied') continue;
      pendingApprovals.push(approval);
      waitingApproval = true;
      break;
    }
    if (eventCount >= limit) break;
  }
  const run = await client.getRun(started.runId);
  const status = waitingApproval && run.status === 'waiting_approval' ? 'waiting_approval' : run.status;
  return {
    sessionId: session.id,
    runId: started.runId,
    status,
    eventCount,
    lastCursor,
    ...(typeof run.answer === 'string' ? { answer: run.answer } : {}),
    ...(typeof run.error === 'string' ? { error: run.error } : {}),
    pendingApprovals,
  };
}
