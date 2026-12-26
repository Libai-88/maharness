import type { MemoryFactFilterWire, MemoryFactStatusWire, MemoryFactWire, MemorySourceWire } from './generated/contracts';

const SOURCE_LABELS: Record<MemorySourceWire, string> = {
  user: '用户',
  agent: '助手',
  tool: '工具',
  import: '导入',
  system: '系统',
};

const STATUS_LABELS: Record<MemoryFactStatusWire, string> = {
  active: '生效中',
  expired: '已过期',
  revoked: '已撤回',
};

export const MEMORY_FILTER_LABELS: Record<MemoryFactFilterWire, string> = {
  all: '全部',
  active: '生效中',
  pinned: '已置顶',
  expired: '已过期',
  revoked: '已撤回',
};

export function memorySourceLabel(source: MemorySourceWire): string {
  return SOURCE_LABELS[source] ?? source;
}

export function memoryStatusLabel(status: MemoryFactStatusWire): string {
  return STATUS_LABELS[status] ?? status;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatMemoryTime(ts: number): string {
  const date = new Date(ts);
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function toLocalDateTimeInput(ts?: number): string {
  if (ts === undefined) return '';
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromLocalDateTimeInput(value: string): number | null {
  if (!value) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function factConfidencePercent(confidence: number): string {
  return `${Math.round(Math.max(0, Math.min(1, confidence)) * 100)}%`;
}

export function visibleConflicts(fact: MemoryFactWire, facts: MemoryFactWire[]): string[] {
  if (fact.conflictsWith.length === 0) return [];
  const known = new Map(facts.map((item) => [item.id, item.text]));
  return fact.conflictsWith.map((id) => known.get(id) ?? `已删除记忆（${id.slice(0, 8)}）`);
}
