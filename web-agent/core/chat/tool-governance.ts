/**
 * 工具全局启停门控与调用画像聚合（对标 Claude Code disallowedTools + Langfuse tool metrics）。
 * 状态保存在本进程单一模块内，由服务端从持久化 config 初始化并在 PUT 策略时同步更新，
 * 保证模型工具目录过滤与执行前 preflight 拦截读取到同一实时快照。
 */

/** 核心恢复/检索工具不允许被禁用，防止关掉后历史归档与回读链断裂。 */
const PROTECTED_TOOLS = new Set(['recall_tool_result', 'search_history', 'read_history']);

let disabledSet: ReadonlySet<string> = new Set();

export function normalizeDisabledTools(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (!name || name.length > 128 || PROTECTED_TOOLS.has(name)) continue;
    seen.add(name);
  }
  return [...seen].sort();
}

export function setDisabledTools(raw: unknown): string[] {
  const list = normalizeDisabledTools(raw);
  disabledSet = new Set(list);
  return list;
}

export function readDisabledTools(): string[] {
  return [...disabledSet].sort();
}

export function isToolDisabled(name: string): boolean {
  return !PROTECTED_TOOLS.has(name) && disabledSet.has(name);
}

export function filterEnabledTools<T extends { name: string }>(tools: readonly T[]): T[] {
  if (disabledSet.size === 0) return [...tools];
  return tools.filter((tool) => !isToolDisabled(tool.name));
}

export interface ToolTraceSample {
  name?: string;
  status: string;
  ts: number;
  durationMs?: number;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
  error?: string;
}

export interface ToolProfile {
  name: string;
  pluginId?: string;
  calls: number;
  okCalls: number;
  errorCalls: number;
  cancelledCalls: number;
  failureRatePct: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  lastCalledAt?: number;
  lastError?: string;
  disabled: boolean;
}

function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return Math.round(sorted[idx] * 10) / 10;
}

interface ProfileBucket {
  calls: number;
  okCalls: number;
  errorCalls: number;
  cancelledCalls: number;
  durations: number[];
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  lastCalledAt?: number;
  lastError?: string;
}

function addSample(bucket: ProfileBucket, step: ToolTraceSample): void {
  bucket.calls++;
  if (step.status === 'error') bucket.errorCalls++;
  else if (step.status === 'cancelled') bucket.cancelledCalls++;
  else bucket.okCalls++;
  if (step.durationMs !== undefined && Number.isFinite(step.durationMs)) bucket.durations.push(Math.max(0, step.durationMs));
  bucket.tokensIn += step.tokensIn ?? 0;
  bucket.tokensOut += step.tokensOut ?? 0;
  bucket.costUsd += step.cost ?? 0;
  if (!bucket.lastCalledAt || step.ts >= bucket.lastCalledAt) bucket.lastCalledAt = step.ts;
  if (step.status === 'error' && step.error) bucket.lastError = step.error.slice(0, 300);
}

function toProfile(name: string, bucket: ProfileBucket, pluginId?: string): ToolProfile {
  const sorted = [...bucket.durations].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    name,
    pluginId,
    calls: bucket.calls,
    okCalls: bucket.okCalls,
    errorCalls: bucket.errorCalls,
    cancelledCalls: bucket.cancelledCalls,
    failureRatePct: bucket.calls > 0 ? Math.round((bucket.errorCalls / bucket.calls) * 1000) / 10 : 0,
    avgMs: sorted.length ? Math.round((sum / sorted.length) * 10) / 10 : 0,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: Math.round((sorted[sorted.length - 1] ?? 0) * 10) / 10,
    tokensIn: bucket.tokensIn,
    tokensOut: bucket.tokensOut,
    costUsd: Math.round(bucket.costUsd * 1e6) / 1e6,
    lastCalledAt: bucket.lastCalledAt,
    lastError: bucket.lastError,
    disabled: isToolDisabled(name),
  };
}

/** 从真实工具调用 trace 聚合工具画像，并合并目录中未产生调用的工具（按调用次数降序）。 */
export function computeToolProfiles(
  steps: readonly ToolTraceSample[],
  catalog: readonly { name: string; pluginId?: string }[] = [],
): ToolProfile[] {
  const buckets = new Map<string, ProfileBucket>();
  const bucketFor = (name: string): ProfileBucket => {
    const existing = buckets.get(name);
    if (existing) return existing;
    const created: ProfileBucket = {
      calls: 0,
      okCalls: 0,
      errorCalls: 0,
      cancelledCalls: 0,
      durations: [],
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
    };
    buckets.set(name, created);
    return created;
  };
  for (const step of steps) {
    const name = (step.name ?? '').trim();
    if (name) addSample(bucketFor(name), step);
  }
  for (const item of catalog) if (item.name && !buckets.has(item.name)) bucketFor(item.name);
  const pluginByName = new Map(catalog.map((c) => [c.name, c.pluginId]));
  return [...buckets.entries()]
    .map(([name, b]) => toProfile(name, b, pluginByName.get(name)))
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
}
