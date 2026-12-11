// ui/src/api.ts —— 后端通信（REST + SSE 流式解析，自研）
import type {
  ApprovalItem,
  BridgeInfo,
  BusEvent,
  CheckpointInfo,
  CommandInfo,
  LockSkill,
  LockValidation,
  Message,
  ModelInfo,
  PersonaInfo,
  PlanState,
  PluginDiagnostic,
  PluginInfo,
  PluginNavItem,
  ProviderDiagnostic,
  ProviderForm,
  ProviderInfo,
  PulledModel,
  Session,
  SkillInfo,
  SkillProposal,
  SkillUsageRow,
  StatsInfo,
  ToolEvidence,
  ToolWarning,
  TraceStep,
  TreeEntry,
  WorkspaceInfo,
} from './types';

// ---- 变更类端点的显式授权凭据（A6-b 的前端侧）----
const TOKEN_KEY = 'maharness-api-token';
const TENANT_KEY = 'maharness-tenant';

/**
 * 为什么 token 存在浏览器 localStorage、而**不是**由服务端下发：
 * 本服务只监听 127.0.0.1，浏览器相对其它本机进程**没有任何额外特权**——
 * 页面能读到的任何 HTTP 通道（GET /api/bootstrap、注入 index.html 的脚本变量）
 * 本机进程同样读得到。所以「服务端把 token 交给前端」等于「token 对攻击者公开」，
 * 这道门会退化成装饰。唯一有意义的来源是**人**把它录进来（设置页一次），
 * 之后它只存在于浏览器 profile 里。
 *
 * 诚实边界：它挡的是"无意图的本机进程"（其它工具/脚本/端口扫描/被注入的插件）
 * 一次 HTTP 调用就批准危险命令、切沙箱根、注入 allow 策略；挡不住同用户身份的
 * 恶意代码（它本就能直接改 data/ 下的文件）。真正的隔离边界是 OS 用户与文件权限。
 */
export function getMutationToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setMutationToken(token: string): void {
  try {
    if (token.trim()) localStorage.setItem(TOKEN_KEY, token.trim());
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* 存不上（隐私模式等）就算了：门会退回未授权态，比假装安全诚实 */
  }
}

export function getTenantId(): string {
  try {
    return localStorage.getItem(TENANT_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setTenantId(tenantId: string): void {
  try {
    if (tenantId.trim()) localStorage.setItem(TENANT_KEY, tenantId.trim());
    else localStorage.removeItem(TENANT_KEY);
  } catch {
    /* 存不上则使用服务端默认租户 */
  }
}

/** 变更类方法始终带凭据头。trusted/remote 部署模式下服务端对 GET/SSE 也强制校验，
 *  GET 401 时会触发 401 分支的重试逻辑（补带头重放一次）。 */
const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const TOKEN_HEADER = 'x-maharness-token';
export function authHeaders(method?: string): Record<string, string> {
  const t = getMutationToken();
  const headers: Record<string, string> = {};
  const tenant = getTenantId();
  if (tenant) headers['x-maharness-tenant'] = tenant;
  if (!t) return headers;
  const m = String(method ?? 'GET').toUpperCase();
  // 变更类始终带；GET/HEAD 也带（local 模式服务端忽略该头，trusted/remote 必需）
  if (MUTATING_METHODS.has(m) || m === 'GET' || m === 'HEAD') headers[TOKEN_HEADER] = t;
  return headers;
}

export async function api<T>(url: string, opts?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(opts?.method),
      ...(opts?.headers as Record<string, string> | undefined),
    },
  });
  if (res.status === 401 && !getMutationToken()) {
    throw new Error('本部署模式要求 API 凭据：请在 设置 → 高级 → 安全 录入服务端 MAHARNESS_API_TOKEN 的值');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg: string = body?.error ?? `HTTP ${res.status}`;
    // 401 要说清下一步做什么：不是"再试一次"，而是"把服务端设的那个值录进来"
    if (res.status === 401 && !/设置/.test(msg)) {
      throw new Error(`${msg}（若服务端已启用 MAHARNESS_API_TOKEN，请在 设置 → 高级 里录入同一个 token）`);
    }
    throw Object.assign(new Error(msg), { code: body?.code });
  }
  return res.json() as Promise<T>;
}

// ---------- SSE 流式对话 ----------

export interface ChatHandlers {
  onRun?(run: import('./run-api').RunInfo): void;
  onStart(traceId: string): void;
  onDelta(text: string): void;
  onReasoning(text: string): void;
  /** id = tool_call_id：同名并发调用靠它配对，不会把两次 read_file 结算成一张卡 */
  onToolStart(id: string | undefined, name: string, args: unknown): void;
  onToolResult(
    id: string | undefined,
    name: string,
    summary: string,
    ok: boolean,
    stored?: boolean,
    evidence?: ToolEvidence[],
    warnings?: ToolWarning[],
    /** 工具结果附带的生成式 UI 视图。 */
    view?: unknown,
  ): void;
  /** 审批挂起：approvalToken 是该次挂起的一次性回答凭据（A6-c），存下并在回答时回带；
   *  meta 让“主执行器自己的审批”也带上 run 归属，不必等清单兜底才显示子运行/委派来源 */
  onApprovalRequired(
    approvalId: string,
    name: string,
    summary: string,
    approvalToken?: string,
    meta?: Pick<ApprovalItem, 'runId' | 'parentRunId' | 'approvalSource' | 'createdAt'>,
  ): void;
  onDone(d: { content: string; reasoning?: string; usage: { input: number; output: number }; cost: number; cached?: boolean }): void;
  /** 角色移交（handoff）：会话控制权交给目标角色 */
  onHandoff?(role: string, objective: string): void;
  /** 成本熔断（budget_hit）：harness 硬边界触发 */
  onBudgetHit?(cost: number, budget: number): void;
  /** 任务契约验收结果：可选，旧调用方无需实现 */
  onTaskVerified?(
    objective: string,
    checks: { ok: boolean; reason?: string }[],
    evidence?: { source: string; detail: string; traceStepId?: string }[],
  ): void;
  onTaskPartial?(
    objective: string,
    checks: { ok: boolean; reason?: string }[],
    evidence?: { source: string; detail: string; traceStepId?: string }[],
  ): void;
  onTaskFailed?(
    objective: string,
    checks: { ok: boolean; reason?: string }[],
    evidence?: { source: string; detail: string; traceStepId?: string }[],
  ): void;
  /** 开放式目标缺少可验证标准：展示可解释推断并等待用户在对话中补充条件。 */
  onTaskInference?(
    objective: string,
    inference: { confidence: number; basis: string; needsConfirmation: boolean; rationale: string },
  ): void;
  /** provider 重试（retry）：当前流式作废重新开始——调用方应清空流式内容重新累积。
   *  reason 让"作废"不再无声：换线路 / 刚才没接上 / 重新用真方式调用。 */
  onRetry?(reason: 'attempt' | 'failover' | 'narration', detail?: string): void;
  /** 前置重活播报（如历史压缩）：让"开口前的十几秒"有话说 */
  onStatus?(text: string): void;
  /** kind=aborted：用户主动停止；kind=max-turns：任务转入可恢复的断点状态 */
  onError(e: string, kind?: ErrorKind): void;
  onEnd?(): void;
}

export type ErrorKind =
  | 'aborted'
  | 'budget'
  | 'deadline'
  | 'max-turns'
  | 'policy'
  | 'tool-loop'
  | 'upstream'
  | 'network'
  | 'busy'
  | 'auth'
  | 'parameter'
  | 'business'
  | 'transient';

/** retry 事件由 App 侧 onRetry handler 处理：App 持有 rAF 合帧缓冲，
 *  能在 retry 时刻算出含未冲刷增量的精确截断边界（retryMarks 状态传给展示层） */

// ---------- 全局事件订阅（Trace 实时面板） ----------

/** 全局事件订阅（Trace 实时面板 / plan / todo / 审批 / provider 健康）。
 *  onState 把"这条常驻连接到底通不通"告诉调用方——断线时界面该有反应，
 *  而不是"实时"灯常亮、数据其实早就不动了。断线后主动重建 EventSource，
 *  避免浏览器在离线恢复后只保留一个已经失效的重连状态。 */
export function subscribeEvents(onEvent: (e: BusEvent) => void, onState?: (s: 'open' | 'down') => void): () => void {
  let es: EventSource | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let retryMs = 1_000;
  const clearRetry = (): void => {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  };
  const connect = (): void => {
    if (stopped) return;
    clearRetry();
    const next = new EventSource('/api/events');
    es = next;
    next.addEventListener('open', () => {
      if (stopped || es !== next) return;
      retryMs = 1_000;
      onState?.('open');
    });
    next.addEventListener('error', () => {
      if (stopped || es !== next) return;
      onState?.('down');
      next.close();
      es = undefined;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        connect();
      }, retryMs);
      retryMs = Math.min(retryMs * 2, 15_000);
    });
    next.addEventListener('event', (ev) => {
      if (stopped || es !== next) return;
      try {
        onEvent(JSON.parse((ev as MessageEvent).data) as BusEvent);
      } catch {
        /* 忽略 */
      }
    });
  };
  const reconnectOnline = (): void => {
    if (stopped) return;
    es?.close();
    es = undefined;
    retryMs = 1_000;
    connect();
  };
  const markOffline = (): void => {
    if (!stopped) {
      onState?.('down');
      es?.close();
      es = undefined;
    }
  };
  window.addEventListener('online', reconnectOnline);
  window.addEventListener('offline', markOffline);
  connect();
  return () => {
    stopped = true;
    clearRetry();
    es?.close();
    es = undefined;
    window.removeEventListener('online', reconnectOnline);
    window.removeEventListener('offline', markOffline);
  };
}

// ---------- 会话 ----------

export const sessionApi = {
  list: () => api<Session[]>('/api/sessions'),
  create: (model: string, provider = '', workspaceId?: string) => api<Session>('/api/sessions', { method: 'POST', body: JSON.stringify({ model, provider, workspaceId }) }),
  rename: (id: string, title: string) => api<Session>(`/api/sessions/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  update: (
    id: string,
    patch: Partial<{
      title: string;
      model: string;
      provider: string;
      mode: string;
      role: string;
      archived: boolean | number;
      pinned: boolean | number;
    }>,
  ) => api<Session>(`/api/sessions/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  remove: (id: string) => api<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),
  batchRemove: (ids: string[]) =>
    api<{ ok: boolean; removed: number }>('/api/sessions/batch-delete', { method: 'POST', body: JSON.stringify({ ids }) }),
  messages: (id: string) => api<Message[]>(`/api/sessions/${id}/messages`),
  /** 断点状态（checkpoint：任务中断后「继续任务」入口的数据源） */
  checkpoint: (id: string) => api<CheckpointInfo>(`/api/sessions/${id}/checkpoint`),
};

/** 斜杠命令执行结果 */
export interface CommandResult {
  ok: boolean;
  type?: 'action' | 'message';
  data?: { action?: string; mode?: string; provider?: string; model?: string; text?: string; roleReset?: boolean };
  error?: string;
}

export const commandsApi = {
  exec: (input: string, sessionId: string) =>
    api<CommandResult>('/api/commands', { method: 'POST', body: JSON.stringify({ input, sessionId }) }),
  list: () => api<{ commands: CommandInfo[] }>('/api/commands/list'),
};

export const statsApi = {
  get: () => api<StatsInfo>('/api/stats'),
};

export const skillsApi = {
  importFolder: (path: string) => api<{ ok: boolean; name: string }>('/api/skills/import', { method: 'POST', body: JSON.stringify({ path }) }),
  list: (workspaceId?: string) => api<{ installed: SkillInfo[]; market: { name: string; description: string }[] }>(`/api/skills${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  install: (name: string) => api<{ ok: boolean }>('/api/skills/install', { method: 'POST', body: JSON.stringify({ name }) }),
  uninstall: (name: string) => api<{ ok: boolean }>(`/api/skills/${name}/uninstall`, { method: 'POST' }),
  read: (name: string, source: string, workspaceId?: string) => api<{ name: string; content: string }>(`/api/skills/${source}/${name}/read${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  /** skills-lock.json（GitHub 源 + 哈希锁）的可同步清单 */
  lock: (workspaceId?: string) =>
    api<{ file: string | null; error?: string; count: number; skills: LockSkill[]; validation?: LockValidation }>(`/api/skills/lock${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  /** 按锁文件安装（默认只装缺失项；force 覆盖并放行哈希不符） */
  sync: (body?: { names?: string[]; force?: boolean }) =>
    api<{
      ok: boolean;
      results: { name: string; ok: boolean; installed?: boolean; skipped?: string; mismatch?: boolean; error?: string }[];
    }>('/api/skills/sync', { method: 'POST', body: JSON.stringify(body ?? {}) }),
  usage: () => api<{ usage: Record<string, SkillUsageRow> }>('/api/skills/usage'),
};

/** 自进化：技能提案的确认回路 */
export const evolveApi = {
  list: () =>
    api<{ proposals: SkillProposal[]; pending: number; toolStats: Record<string, { calls: number; fails: number; lastFailTs: number }> }>(
      '/api/evolve/proposals',
    ),
  accept: (id: string) => api<{ ok: boolean; name?: string; error?: string }>(`/api/evolve/${id}/accept`, { method: 'POST' }),
  reject: (id: string) => api<{ ok: boolean; error?: string }>(`/api/evolve/${id}/reject`, { method: 'POST' }),
  remove: (id: string) => api<{ ok: boolean }>(`/api/evolve/${id}/delete`, { method: 'POST' }),
};

/** 用户规则：全局/项目提示规则文件 + 策略规则 */
export interface RuleFileInfo {
  name: string;
  content: string;
  revision?: string;
}
export interface RulesView {
  paths: { globalDir: string; globalPolicy: string; projectRoot: string };
  policy: { id: string; effect: string; tool: string; argPattern?: string; pathPattern?: string; reason?: string; enabled?: boolean }[];
  policyRevisions: { global: string; project: string };
  ruleFileRevisions: { global: Record<string, string>; project: Record<string, string> };
  policyFiles: string[];
  errors: string[];
  globalFiles: RuleFileInfo[];
  projectFiles: RuleFileInfo[];
  promptChars: number;
}

export interface PolicyDiffEntry {
  id: string;
  change: 'added' | 'removed' | 'changed';
  fields?: string[];
}

export interface PolicyDryRunView {
  ok: boolean;
  changed: boolean;
  diff: PolicyDiffEntry[];
  probes: {
    tool: string;
    changed: boolean;
    current: { decision: string; ruleId?: string };
    candidate: { decision: string; ruleId?: string };
  }[];
  issues: { level: 'error' | 'warning'; code: string; ruleId?: string; message: string }[];
  blanketAllow?: { id?: string; tool: string }[];
}

export interface PolicySnapshot {
  name: string;
  scope: 'global' | 'project';
  createdAt: number;
  bytes: number;
}

export const rulesApi = {
  get: () => api<RulesView>('/api/rules'),
  putGlobal: (name: string, content: string, revision: string) =>
    api<{ ok: boolean }>(`/api/rules/global/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify({ content, revision }) }),
  putProject: (path: string, content: string, revision: string) =>
    api<{ ok: boolean }>('/api/rules/project', { method: 'PUT', body: JSON.stringify({ path, content, revision }) }),
  putPolicy: (scope: 'global' | 'project', rules: RulesView['policy'], revision: string) =>
    api<{ ok: boolean; revision: string; error?: string }>('/api/rules/policy', {
      method: 'PUT',
      body: JSON.stringify({ scope, rules, revision }),
    }),
  dryRun: (scope: 'global' | 'project', rules: RulesView['policy'], probes: { tool: string; args?: unknown }[] = []) =>
    api<PolicyDryRunView>('/api/rules/policy/dry-run', { method: 'POST', body: JSON.stringify({ scope, rules, probes }) }),
  history: (scope?: 'global' | 'project') => api<PolicySnapshot[]>(`/api/rules/policy/history${scope ? `?scope=${scope}` : ''}`),
  rollback: (scope: 'global' | 'project', snapshot: string, revision: string) =>
    api<{ ok: boolean; revision: string; snapshot?: string; error?: string }>('/api/rules/policy/rollback', {
      method: 'POST',
      body: JSON.stringify({ scope, snapshot, revision }),
    }),
};

export const cacheApi = {
  clear: (scope: 'all' | 'l1' | 'l2' = 'all') =>
    api<{ ok: boolean; tenantId: string; scope: string; removed: { l1: number; l2: number } }>('/api/cache/clear', {
      method: 'POST',
      body: JSON.stringify({ scope }),
    }),
};

export const workspacesApi = {
  folders: (path?: string, includeHidden = false) => api<{ path: string; parent: string; folders: { name: string; path: string }[]; selectable: boolean }>('/api/workspaces/folders', { method: 'POST', body: JSON.stringify({ path, includeHidden }) }),
  list: () => api<WorkspaceInfo[]>('/api/workspaces'),
  add: (path: string, name?: string) => api<WorkspaceInfo>('/api/workspaces', { method: 'POST', body: JSON.stringify({ path, name }) }),
  remove: (id: string) => api<{ ok: boolean }>(`/api/workspaces/${id}`, { method: 'DELETE' }),
  switchTo: (path: string) =>
    api<{ ok: boolean; current: string }>('/api/workspaces/switch', { method: 'POST', body: JSON.stringify({ path }) }),
};

export const fileApi = {
  tree: (path: string, session?: string, workspaceId?: string) => api<{ path: string; entries: TreeEntry[] }>(`/api/files/tree?path=${encodeURIComponent(path)}${session ? `&session=${encodeURIComponent(session)}` : ''}${workspaceId ? `&workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  read: (path: string, session?: string, workspaceId?: string) => api<{ path: string; text: string; encoding: string }>(`/api/files/read?path=${encodeURIComponent(path)}${session ? `&session=${encodeURIComponent(session)}` : ''}${workspaceId ? `&workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  write: (path: string, content: string, session?: string, workspaceId?: string) =>
    api<{ ok: boolean; path: string }>(`/api/files/write${session ? `?session=${encodeURIComponent(session)}` : workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`, { method: 'POST', body: JSON.stringify({ path, content }) }),
  search: (q: string, session?: string, workspaceId?: string) => api<{ query: string; results: { path: string; size: number }[] }>(`/api/files/search?q=${encodeURIComponent(q)}${session ? `&session=${encodeURIComponent(session)}` : ''}${workspaceId ? `&workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  open: (path: string, session?: string, workspaceId?: string) => api<{ ok: boolean; path: string }>(`/api/files/open${session ? `?session=${encodeURIComponent(session)}` : workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`, { method: 'POST', body: JSON.stringify({ path }) }),
};

/** 沙箱 git（状态 / 提交 / 推送） */
export interface GitStatus {
  repo: boolean;
  branch: string;
  ahead: number;
  staged: { path: string; status: string }[];
  changes: { path: string; status: string }[];
}

export const gitApi = {
  status: (session?: string, workspaceId?: string) => api<GitStatus>(`/api/git/status${session ? `?session=${encodeURIComponent(session)}` : workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  commit: (message: string, session?: string, workspaceId?: string) => api<{ ok: boolean }>(`/api/git/commit${session ? `?session=${encodeURIComponent(session)}` : workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`, { method: 'POST', body: JSON.stringify({ message }) }),
  // 服务端契约：push 改变远端共享状态，要求显式 confirm:true 确认（不传必 400）
  push: (session?: string, workspaceId?: string) => api<{ ok: boolean }>(`/api/git/push${session ? `?session=${encodeURIComponent(session)}` : workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`, { method: 'POST', body: JSON.stringify({ confirm: true }) }),
};

/** 运行时配置（上下文管理 / 缓存参数 / 思维链预算与语言 / 模型路由） */
export interface RoutingTarget {
  value: string;
  label: string;
  vision: boolean;
  tools: boolean;
  reasoning: boolean;
  contextWindow: number;
}

export interface RuntimeConfig {
  revision?: string;
  context: { maxTokens: number; truncateInject: boolean };
  cache: { l1Enabled?: boolean; l1Threshold: number; l2TtlMin: number; l3Enabled: boolean };
  agent: {
    reasoningBudget: number;
    reasoningTotalBudget: number;
    thinkInEnglish: boolean;
    fallbackProviders?: string[];
    modelRouting: Record<string, string>;
  };
  provider: { circuitBreakerThreshold: number; circuitBreakerResetMs: number };
  routingTargets?: RoutingTarget[];
  taskTypes?: string[];
}

let latestConfigRevision: string | undefined;

export const configApi = {
  get: async () => {
    const result = await api<RuntimeConfig>('/api/config');
    latestConfigRevision = result.revision;
    return result;
  },
  patch: async (patch: {
    context?: Partial<RuntimeConfig['context']>;
    cache?: Partial<RuntimeConfig['cache']>;
    agent?: Partial<RuntimeConfig['agent']>;
    provider?: Partial<RuntimeConfig['provider']>;
    checkpoint?: { retentionDays?: number };
  }) => {
    const result = await api<{ ok: boolean; revision?: string }>('/api/config', {
      method: 'PATCH',
      body: JSON.stringify({ ...patch, ...(latestConfigRevision ? { revision: latestConfigRevision } : {}) }),
    });
    latestConfigRevision = result.revision ?? latestConfigRevision;
    return result;
  },
};

/** 元信息（数据/审计目录路径） */
/** 安全姿态（只读）：哪些门开着、主密钥是否可用、审批门是否被策略整体放行。
 *  服务端保证不含任何密钥材料（token / api_key / secret.key 不外泄）。 */
export interface SecurityPosture {
  bind: string;
  mutationAuthRequired: boolean;
  mutationTokenHeader: string;
  approvalTokenRequired: boolean;
  masterKey: { state: string; available: boolean; path: string; message?: string | null; backupPath?: string | null };
  credentials: { broken: { id: string; label: string; reason: string }[] };
  policy: { available: boolean; files?: string[]; blanketAllow?: { file: string; tool: string; id: string }[] };
}

export const securityApi = {
  get: () => api<SecurityPosture>('/api/security'),
};

export const metaApi = {
  paths: () => api<{ sandboxRoot: string; dbFile: string; tracesDir: string; configFile: string }>('/api/meta/paths'),
  open: (kind: string) =>
    api<{ ok: boolean; kind: string; path: string }>('/api/meta/open', { method: 'POST', body: JSON.stringify({ kind }) }),
};

export const approvalsApi = {
  /** 回答审批：带上该次挂起下发的一次性凭据（A6-c，头与 body 双通道，服务端任认其一）；
   *  变更类凭据头 x-maharness-token 由 api() 统一注入（A6-b）。 */
  respond: (id: string, approved: boolean, approvalToken?: string) =>
    api<{ ok: boolean }>(`/api/approvals/${id}`, {
      method: 'POST',
      headers: approvalToken ? { 'x-maharness-approval-token': approvalToken } : undefined,
      body: JSON.stringify({ approved, ...(approvalToken ? { approvalToken } : {}) }),
    }),
  /** 挂起清单：刷新页面后审批卡原位复原（可按会话过滤）——服务端在等，用户必须看得见 */
  list: (sessionId?: string) =>
    api<{ pending: ApprovalItem[] }>(sessionId ? `/api/approvals?sessionId=${encodeURIComponent(sessionId)}` : '/api/approvals'),
};

export const modelsApi = { list: () => api<ModelInfo[]>('/api/models') };

export const providersApi = {
  list: () => api<ProviderInfo[]>('/api/providers'),
  checkTools: (id: string, model?: string) =>
    api<{ status: 'confirmed' | 'not_confirmed' | 'unknown'; checkedAt?: number; reason?: string }>(
      `/api/providers/${encodeURIComponent(id)}/tool-check`,
      { method: 'POST', body: JSON.stringify({ model }) },
    ),
  diagnose: (id: string) => api<ProviderDiagnostic>(`/api/providers/${encodeURIComponent(id)}/diagnose`),
  create: (form: ProviderForm) => api<ProviderInfo>('/api/providers', { method: 'POST', body: JSON.stringify(form) }),
  update: (id: string, form: Partial<ProviderForm> & { enabled?: boolean; expectedUpdatedAt?: number }) =>
    api<ProviderInfo>(`/api/providers/${id}`, { method: 'PATCH', body: JSON.stringify(form) }),
  remove: (id: string, expectedUpdatedAt: number) =>
    api<{ ok: boolean }>(`/api/providers/${id}`, { method: 'DELETE', body: JSON.stringify({ expectedUpdatedAt }) }),
  test: (body: { baseUrl: string; apiKey: string; model: string; protocol?: string; providerId?: string }) =>
    api<{ ok: boolean; latencyMs?: number; message?: string; error?: string; authFailed?: boolean }>('/api/providers/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /** 拉取供应商模型与能力（openai / anthropic / ollama 三协议）；编辑已保存供应商时 Key 可留空 */
  fetchModels: (body: { baseUrl: string; apiKey: string; protocol?: string; providerId?: string; persist?: boolean }) =>
    api<{ ok: boolean; protocol?: string; count?: number; models: PulledModel[] }>('/api/providers/models', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /** 手改单个模型的能力位/价格（模型名走 query，可含 / 与 : ） */
  patchModel: (id: string, modelId: string, body: Record<string, unknown>) =>
    api<{ ok: boolean }>(`/api/providers/${encodeURIComponent(id)}/models?model=${encodeURIComponent(modelId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
};

export const personasApi = {
  list: () => api<PersonaInfo[]>('/api/personas'),
  create: (body: { name: string; content: string }) => api<PersonaInfo>('/api/personas', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: string, body: Partial<{ name: string; content: string; enabled: boolean }>) =>
    api<PersonaInfo>(`/api/personas/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  remove: (id: string) => api<{ ok: boolean }>(`/api/personas/${id}`, { method: 'DELETE' }),
};

export const pluginsApi = {
  list: () => api<PluginInfo[]>('/api/plugins'),
  diagnostics: () => api<PluginDiagnostic[]>('/api/plugins/diagnostics'),
  action: (id: string, action: 'enable' | 'disable' | 'reload' | 'uninstall') =>
    api<{ ok: boolean; state: string }>(`/api/plugins/${id}/actions`, { method: 'POST', body: JSON.stringify({ action }) }),
  open: (id: string) => api<{ ok: boolean; path: string }>(`/api/plugins/${id}/open`, { method: 'POST' }),
};

/** 插件声明的前端标签页（声明式导航）：前端遍历它生成导航，不硬编码任何插件页面 */
export const navApi = {
  list: () => api<{ items: PluginNavItem[] }>('/api/nav'),
  /** panel 模式：取插件的 HTML 片段 */
  panel: (url: string) => api<{ title: string; html: string }>(url),
};

export const traceApi = {
  stats: () => api<{ trace: Record<string, number>; cache: Record<string, number>; l1Enabled: boolean }>('/api/trace/stats'),
  byTraceId: (traceId: string) => api<{ steps: TraceStep[] }>(`/api/trace?trace_id=${encodeURIComponent(traceId)}`),
};

/** 目标计划（goal-plan 插件）：计划只活在插件内存里，刷新后靠这个端点把卡找回来 */
export const planApi = {
  get: (sessionId: string) => api<{ plan: PlanState | null }>(`/api/plugins/goal-plan/plan?sessionId=${encodeURIComponent(sessionId)}`),
};

/** 办公工作台（workbench 插件）：桥接状态。
 *  仅插件详情用途保留；工作台标签页由插件声明的 nav.status 端点驱动（前端通用轮询）。 */
export const workbenchApi = {
  bridge: () => api<BridgeInfo>('/api/plugins/workbench/wb/bridge'),
};
