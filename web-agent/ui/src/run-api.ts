import type { GoalClosureWire, RunEvidencePack } from './generated/contracts';
import type { MaterialRef } from './material-api';
import { api, type ChatHandlers, type ErrorKind } from './api';
import { fullAccessRiskAccepted, harnessProfileOf, readAgentMode, type AgentMode, type HarnessProfile } from './harness-profile';
import { subscribeRunWithProjection, type RunProjectionOptions } from './run-subscription';
export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'stopping' | 'interrupted' | 'completed' | 'failed' | 'cancelled';
export type RuleSource = 'runtime' | 'user' | 'project' | 'skill' | 'plugin' | 'example';
export interface RuleDescriptor {
  id: string;
  label: string;
  source: RuleSource;
  scope: 'runtime' | 'workspace' | 'run';
  priority: number;
  trust: 'core' | 'user' | 'reference';
  contentHash: string;
  active: boolean;
}
export type { RunInfo } from './run-info';
import type { RunInfo } from './run-info';
export interface RunArtifact {
  id: string;
  runId: string;
  callId: string;
  kind: string;
  label: string;
  ref: string;
  createdAt: number;
  metadata?: {
    status?: 'draft' | 'final';
    format?: string;
    draftId?: string;
    draftVersion?: string;
    count?: number;
    appliedBlockIds?: string[];
    skipped?: { blockId: string; reason: string }[];
  };
}
export type RunSummary = Pick<RunInfo, 'id' | 'sessionId' | 'parentId' | 'objective' | 'status' | 'origin' | 'updatedAt'>;
export interface ModelCall {
  id: string;
  purpose: string;
  providerId: string;
  model: string;
  actualModel?: string;
  status: string;
  usageStatus: string;
  priceSource: string;
  cost?: number;
  input?: number;
  output?: number;
  inputEstimate: number;
  finishReason?: string;
  errorCode?: string;
}
export interface ModelInput {
  callId?: string;
  purpose?: string;
  diagnostics?: {
    messageTokens: number;
    toolTokens: number;
    sources: { source: string; tokens: number }[];
    toolSources?: { name: string; tokens: number }[];
    measurement?: 'estimated' | 'tokenizer';
    capabilityRevision?: number;
    fingerprint: string;
    attemptId?: string;
    resumedFromTurn?: number;
  };
  id: string;
  turn: number;
  providerId: string;
  model: string;
  createdAt: number;
  usage?: { inputTokens: number; window: number; outputReserve: number; outputLimitSource?: 'model' | 'default' };
  messages: { role: string; content: string | null; context?: { source: string; trust: string; retention: string } }[];
  tools: { name: string }[];
}
export interface RunTool {
  id: string;
  name: string;
  status: string;
  argsSummary: string;
  startedAt?: number;
  finishedAt?: number | null;
  version?: string;
  sideEffect?: 'none' | 'read' | 'write' | 'external' | 'irreversible';
  sideEffectOutcome?: 'none' | 'not_started' | 'applied' | 'unknown';
  failure?: { code: string; retryable: boolean; outcome: 'not_started' | 'applied' | 'unknown' };
}
export interface PluginGrant {
  enabled: boolean;
  permissions: string[];
  dependencies: string[];
}
export interface TaskPluginInfo {
  id: string;
  version: string;
  hash: string;
  scope: string;
  owner: string;
  state: string;
  error?: string;
  files: string[];
  manifest: { name: string; requires?: string[]; permissions: { capabilities: Record<string, string[]> } };
}
export interface WorkspacePermission {
  workspace: string;
  profile: 'standard' | 'developer';
  revision: number;
  pluginDevelopment?: PluginGrant;
  allowedPluginDependencies?: string[];
}
export const activeRun = (run: RunInfo) => ['queued', 'running', 'waiting_approval', 'stopping'].includes(run.status);
export const runLabels: Record<RunStatus, string> = {
  queued: '排队中',
  running: '执行中',
  waiting_approval: '等待审批',
  stopping: '停止中',
  interrupted: '已中断',
  completed: '执行完成',
  failed: '失败',
  cancelled: '已取消',
};
export const runsApi = {
  plugins: (id: string) => api<{ plugins: TaskPluginInfo[]; grant: PluginGrant }>(`/api/v2/runs/${id}/plugins`),
  savePlugin: (id: string, plugin: TaskPluginInfo) =>
    api(`/api/v2/runs/${id}/plugins/${encodeURIComponent(plugin.id)}/save`, {
      method: 'POST',
      body: JSON.stringify({ hash: plugin.hash }),
    }),
  setPluginDevelopment: (grant: PluginGrant, revision: number) =>
    api<WorkspacePermission>('/api/v2/workspace/plugin-development', { method: 'PUT', body: JSON.stringify({ ...grant, revision }) }),
  list: (sessionId?: string) => api<RunInfo[]>(`/api/v2/runs${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''}`),
  /** 切会话只需最新一条根任务（完整 RunInfo），替代旧拉取 500 条全量列表再 find。 */
  latestRoot: (sessionId: string) => api<RunInfo[]>(`/api/v2/runs?sessionId=${encodeURIComponent(sessionId)}&rootOnly=1&limit=1`),
  activeSummaries: (sessionId?: string) =>
    api<RunSummary[]>(`/api/v2/runs?activeOnly=1${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ''}`),
  summaries: () => api<RunSummary[]>('/api/v2/runs?summary=1'),
  get: (id: string) => api<RunInfo>(`/api/v2/runs/${id}`),
  evidence: (id: string) => api<{ pack: RunEvidencePack; goal?: GoalClosureWire }>(`/api/v2/runs/${id}/evidence`),
  create: (
    session: string,
    message: string,
    model?: string,
    provider?: string,
    frameworkChangeId?: string,
    materials?: MaterialRef[],
    reworkOfRunId?: string,
    agentMode?: AgentMode,
    requestKey?: string,
    fullAccess?: { confirm: boolean; acceptRisk: boolean; overrideReadOnly?: boolean },
    preferences?: { reasoningEffort?: string; contextPreset?: string },
    images?: string[],
  ) =>
    api<{ runId: string; run: RunInfo }>(`/api/v2/sessions/${session}/runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': requestKey ?? crypto.randomUUID() },
      body: JSON.stringify({
        message,
        images: images?.length ? images : undefined,
        model: model || undefined,
        provider: provider || undefined,
        frameworkChangeId,
        materials,
        reworkOfRunId,
        agentMode,
        harnessProfile: agentMode ? harnessProfileOf(agentMode) : undefined,
        confirmFullAccess: fullAccess?.confirm === true ? true : undefined,
        acceptFullAccessRisk: fullAccess?.acceptRisk === true ? true : undefined,
        overrideReadOnly: fullAccess?.overrideReadOnly === true ? true : undefined,
        reasoningEffort: preferences?.reasoningEffort,
        contextPreset: preferences?.contextPreset,
      }),
    }),
  supplement: (id: string, message: string) =>
    api(`/api/v2/runs/${id}/messages`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ message }),
    }),
  cancel: (id: string) => api<RunInfo>(`/api/v2/runs/${id}/cancel`, { method: 'POST' }),
  pause: (id: string) => api<RunInfo>(`/api/v2/runs/${id}/cancel`, { method: 'POST', body: JSON.stringify({ resumable: true }) }),
  resume: (id: string) => api<RunInfo>(`/api/v2/runs/${id}/resume`, { method: 'POST' }),
  calls: (id: string, offset = 0) => api<ModelCall[]>(`/api/v2/runs/${id}/model-calls?offset=${offset}`),
  acknowledgeBilling: (id: string) => api<RunInfo>(`/api/v2/runs/${id}/billing/acknowledge`, { method: 'POST' }),
  children: (id: string) => api<RunInfo[]>(`/api/v2/runs/${id}/children`),
  artifacts: (id: string) => api<RunArtifact[]>(`/api/v2/runs/${id}/artifacts`),
  tools: (id: string) => api<RunTool[]>(`/api/v2/runs/${id}/tools`),
  inputs: (id: string, before?: string) =>
    api<ModelInput[]>(`/api/v2/runs/${id}/inputs${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  result: (id: string, callId: string, offset = 0) =>
    api<{ content: string; nextOffset?: number }>(`/api/v2/runs/${id}/results/${callId}?offset=${offset}&limit=8000`),
  permission: () => api<WorkspacePermission>('/api/v2/workspace/permissions'),
  setPermission: (profile: WorkspacePermission['profile'], revision: number) =>
    api<WorkspacePermission>('/api/v2/workspace/permissions', { method: 'PUT', body: JSON.stringify({ profile, revision }) }),
};
function dispatch(event: string, d: Record<string, unknown>, h: Partial<ChatHandlers>) {
  const checks = (d.checks ?? []) as { ok: boolean; reason?: string }[];
  switch (event) {
    case 'start':
      h.onStart?.(String(d.traceId ?? ''));
      break;
    case 'status':
      h.onStatus?.(String(d.text ?? ''));
      break;
    case 'delta':
      h.onDelta?.(String(d.text ?? ''));
      break;
    case 'reasoning':
      h.onReasoning?.(String(d.text ?? ''));
      break;
    case 'tool_start':
      h.onToolStart?.(d.id as string | undefined, String(d.name), d.args);
      break;
    case 'tool_result':
      return h.onToolResult?.(
        d.id as string | undefined,
        String(d.name),
        String(d.summary ?? ''),
        Boolean(d.ok),
        Boolean(d.stored),
        d.evidence as never,
        d.warnings as never,
        d.view,
      );
    case 'approval_required':
      if (d.active !== false)
        h.onApprovalRequired?.(String(d.approvalId), String(d.name), String(d.summary), d.approvalToken as string | undefined, {
          runId: d.runId as string | undefined,
          parentRunId: d.parentRunId as string | undefined,
          approvalSource: d.approvalSource as 'subagent' | 'parallel' | undefined,
          createdAt: d.createdAt as number | undefined,
        });
      break;
    case 'done':
      h.onDone?.(d as Parameters<ChatHandlers['onDone']>[0]);
      break;
    case 'retry':
      h.onRetry?.(d.reason as 'attempt' | 'failover', d.detail as string);
      break;
    case 'budget_hit':
      h.onBudgetHit?.(Number(d.cost), Number(d.budget));
      break;
    case 'task_verified':
      h.onTaskVerified?.(String(d.objective), checks, d.evidence as never);
      break;
    case 'task_partial':
      h.onTaskPartial?.(String(d.objective), checks, d.evidence as never);
      break;
    case 'task_failed':
      h.onTaskFailed?.(String(d.objective), checks, d.evidence as never);
      break;
    case 'error':
      h.onError?.(String(d.error), d.kind as ErrorKind);
      break;
  }
}
/** Each connection resumes from its last delivered sequence, without creating an execution. */
export async function subscribeRun(
  id: string,
  h: Partial<ChatHandlers>,
  signal?: AbortSignal,
  after = 0,
  projection?: RunProjectionOptions,
): Promise<void> {
  return subscribeRunWithProjection(id, h, { getRun: runsApi.get, activeRun, runLabels, dispatch }, signal, after, projection);
}
export async function streamChat(
  session: string,
  body: {
    message?: string;
    images?: string[];
    model?: string;
    provider?: string;
    resume?: boolean;
    frameworkChangeId?: string;
    materials?: MaterialRef[];
    reworkOfRunId?: string;
    agentMode?: AgentMode;
    /** 兼容旧调用方；agentMode 优先。 */
    harnessProfile?: HarnessProfile;
    confirmFullAccess?: boolean;
    acceptFullAccessRisk?: boolean;
    overrideReadOnly?: boolean;
    requestKey?: string;
    reasoningEffort?: string;
    contextPreset?: string;
  },
  h: ChatHandlers,
  signal?: AbortSignal,
  projection?: RunProjectionOptions,
) {
  try {
    const requestedMode =
      body.agentMode ?? (body.harnessProfile === 'freehand' ? 'minimal' : body.harnessProfile === 'guided' ? 'standard' : undefined);
    const agentMode = body.reworkOfRunId ? undefined : (requestedMode ?? readAgentMode());
    const fullAccepted = agentMode === 'full' && fullAccessRiskAccepted();
    const record = body.resume
      ? await runsApi.resume((await runsApi.list(session)).find((run) => !run.parentId && run.status === 'interrupted')?.id ?? '')
      : (
          await runsApi.create(
            session,
            body.message ?? '',
            body.model,
            body.provider,
            body.frameworkChangeId,
            body.materials,
            body.reworkOfRunId,
            agentMode,
            body.requestKey,
            {
              confirm: body.confirmFullAccess === true || fullAccepted,
              acceptRisk: body.acceptFullAccessRisk === true || fullAccepted,
              overrideReadOnly: body.overrideReadOnly === true || agentMode === 'full',
            },
            { reasoningEffort: body.reasoningEffort, contextPreset: body.contextPreset },
            body.images,
          )
        ).run;
    h.onRun?.(record);
    await subscribeRun(record.id, h, signal, record.eventCursor ?? 0, projection);
  } catch (error) {
    if (!signal?.aborted) h.onError?.(error instanceof Error ? error.message : String(error));
  }
}
