/**
 * 子代理/外部引擎调用账本（对标 OpenHands delegation traces 与 Langfuse subagent spans）。
 * 记录每次委派的耗时、token 与成本，按父任务/会话归组，供设置页树形观测。
 */
export interface SubagentCostEntry {
  id: string;
  kind: 'subagent' | 'external';
  parentRunId?: string;
  sessionId?: string;
  objective: string;
  model?: string;
  providerId?: string;
  engineId?: string;
  startedAt: number;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  costStatus: 'reported' | 'unknown';
  status: 'ok' | 'error' | 'cancelled';
  error?: string;
}

const MAX_ENTRIES = 300;
const LEDGER_KEY = Symbol.for('maharness.subagent.costLedger');
const ledgerHolder = globalThis as unknown as Record<symbol, SubagentCostEntry[] | undefined>;
const existingEntries = ledgerHolder[LEDGER_KEY];
const entries = existingEntries ?? [];
if (!existingEntries) ledgerHolder[LEDGER_KEY] = entries;

export function recordSubagentCost(input: Omit<SubagentCostEntry, 'id'> & { id?: string }): SubagentCostEntry {
  const entry: SubagentCostEntry = {
    ...input,
    id: input.id ?? `sg-${input.startedAt.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    objective: input.objective.slice(0, 160),
    durationMs: Math.max(0, Math.round(input.durationMs)),
    tokensIn: Math.max(0, Math.round(input.tokensIn)),
    tokensOut: Math.max(0, Math.round(input.tokensOut)),
    costUsd: Number.isFinite(input.costUsd) ? Math.max(0, input.costUsd) : 0,
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  return entry;
}

/** 子代理一次执行结束后的账本结算适配，避免调用方内联过长。 */
export function settleSubagentRun(input: {
  traceId: string;
  runId?: string;
  sessionId?: string;
  objective: string;
  model: string;
  providerId: string;
  startedAt: number;
  usage: { input: number; output: number };
  cost: number;
  error?: string;
  cancelled: boolean;
}): SubagentCostEntry {
  return recordSubagentCost({
    id: input.traceId,
    kind: 'subagent',
    ...(input.runId ? { parentRunId: input.runId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    objective: input.objective,
    model: input.model,
    providerId: input.providerId,
    startedAt: input.startedAt,
    durationMs: Date.now() - input.startedAt,
    tokensIn: input.usage.input,
    tokensOut: input.usage.output,
    costUsd: input.cost,
    costStatus: input.cost > 0 ? 'reported' : 'unknown',
    status: input.error ? (input.cancelled ? 'cancelled' : 'error') : 'ok',
    ...(input.error ? { error: input.error.slice(0, 200) } : {}),
  });
}

export interface SubagentCostGroup {
  groupId: string;
  calls: number;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  items: SubagentCostEntry[];
}

export interface SubagentCostSnapshot {
  totalCalls: number;
  totalDurationMs: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalCostUsd: number;
  groups: SubagentCostGroup[];
}

export function subagentCostSnapshot(): SubagentCostSnapshot {
  const sorted = [...entries].sort((a, b) => b.startedAt - a.startedAt);
  const bucket = new Map<string, SubagentCostEntry[]>();
  for (const item of sorted) {
    const key = item.parentRunId ? `run:${item.parentRunId}` : item.sessionId ? `session:${item.sessionId}` : 'local';
    const list = bucket.get(key) ?? [];
    list.push(item);
    bucket.set(key, list);
  }
  const groups: SubagentCostGroup[] = [...bucket.entries()].map(([groupId, items]) => ({
    groupId,
    calls: items.length,
    durationMs: items.reduce((sum, item) => sum + item.durationMs, 0),
    tokensIn: items.reduce((sum, item) => sum + item.tokensIn, 0),
    tokensOut: items.reduce((sum, item) => sum + item.tokensOut, 0),
    costUsd: items.reduce((sum, item) => sum + item.costUsd, 0),
    items,
  }));
  return {
    totalCalls: sorted.length,
    totalDurationMs: sorted.reduce((sum, item) => sum + item.durationMs, 0),
    totalTokensIn: sorted.reduce((sum, item) => sum + item.tokensIn, 0),
    totalTokensOut: sorted.reduce((sum, item) => sum + item.tokensOut, 0),
    totalCostUsd: sorted.reduce((sum, item) => sum + item.costUsd, 0),
    groups,
  };
}

export function resetSubagentCostLedger(): void {
  entries.length = 0;
}
