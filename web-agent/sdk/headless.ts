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
}

export interface PendingApproval {
  id: string;
  summary?: string;
}

export interface HeadlessOptions {
  prompt: string;
  model: string;
  provider: string;
  sessionId?: string;
  workspaceId?: string;
  agentMode?: 'minimal' | 'standard' | 'full';
  requestKey?: string;
  maxEvents?: number;
  signal?: AbortSignal;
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
  pendingApprovals: PendingApproval[];
}

function approvalOf(data: Record<string, unknown>): PendingApproval {
  return {
    id: String(data.approvalId ?? ''),
    ...(typeof data.summary === 'string' ? { summary: data.summary } : {}),
  };
}

/**
 * 非交互运行：只观察事件，不自动批准任何写操作/审批。
 * 遇到 active 审批立即返回 waiting_approval（后台运行保持等待，交给外部交互入口处理）。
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
  const started = await client.startRun(session.id, options.prompt, {
    ...(options.requestKey ? { requestKey: options.requestKey } : {}),
    ...(options.agentMode ? { agentMode: options.agentMode } : {}),
  });
  let eventCount = 0;
  let lastCursor = 0;
  const pendingApprovals: PendingApproval[] = [];
  let waitingApproval = false;
  const limit = options.maxEvents ?? 5000;
  for await (const event of client.events(started.runId, 0, options.signal)) {
    eventCount += 1;
    lastCursor = event.seq;
    options.onEvent?.(event);
    if (event.type === 'approval_required' && event.data.active !== false) {
      pendingApprovals.push(approvalOf(event.data));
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
