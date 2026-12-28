import type { RunTool } from './run-api';
import { toolStatusLabel } from './run-status';
import {
  TOOL_FAILURE_OUTCOME_LABELS,
  TOOL_JOURNAL_STATUS_ORDER,
  TOOL_OUTCOME_LABELS,
  TOOL_SIDE_EFFECT_LABELS,
} from './run-tool-journal-labels';

export type ToolJournalSort = 'order' | 'started-desc' | 'started-asc' | 'duration-desc' | 'duration-asc';

export interface ToolJournalFilters {
  query: string;
  status: string;
  sideEffect: string;
  failure: string;
  sort: ToolJournalSort;
}

export const DEFAULT_TOOL_JOURNAL_FILTERS: ToolJournalFilters = {
  query: '',
  status: 'all',
  sideEffect: 'all',
  failure: 'all',
  sort: 'order',
};

export function toolJournalStatusOptions(tools: readonly RunTool[]): string[] {
  const seen = new Set<string>(TOOL_JOURNAL_STATUS_ORDER);
  for (const tool of tools) if (tool.status) seen.add(tool.status);
  return [...seen];
}

export function hasActiveToolJournalFilters(filters: ToolJournalFilters): boolean {
  return (
    filters.query.trim().length > 0 ||
    filters.status !== 'all' ||
    filters.sideEffect !== 'all' ||
    filters.failure !== 'all' ||
    filters.sort !== 'order'
  );
}

export function toolDurationMs(tool: Pick<RunTool, 'startedAt' | 'finishedAt'>): number | undefined {
  if (typeof tool.startedAt !== 'number' || typeof tool.finishedAt !== 'number') return undefined;
  if (!Number.isFinite(tool.startedAt) || !Number.isFinite(tool.finishedAt)) return undefined;
  return Math.max(0, tool.finishedAt - tool.startedAt);
}

export function formatToolDuration(ms: number | undefined): string {
  if (ms === undefined) return '耗时未记录';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  return `${seconds < 10 ? seconds.toFixed(2) : seconds.toFixed(1)} s`;
}

export function formatToolTime(timestamp: number | null | undefined): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return '未记录';
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function compareNumbersMissingLast(left: number | undefined, right: number | undefined, direction: 1 | -1): number {
  if (left === undefined && right === undefined) return 0;
  if (left === undefined) return 1;
  if (right === undefined) return -1;
  return direction * (left - right);
}

function searchText(tool: RunTool): string {
  const sideEffect = tool.sideEffect ? `${tool.sideEffect} ${TOOL_SIDE_EFFECT_LABELS[tool.sideEffect] ?? tool.sideEffect}` : '未声明';
  const outcome = tool.sideEffectOutcome ? `${tool.sideEffectOutcome} ${TOOL_OUTCOME_LABELS[tool.sideEffectOutcome] ?? ''}` : '';
  const failure = tool.failure
    ? `${tool.failure.code} ${tool.failure.outcome} ${TOOL_FAILURE_OUTCOME_LABELS[tool.failure.outcome] ?? ''} ${tool.failure.retryable ? '可重试' : '不可自动重试'}`
    : '';
  return [tool.id, tool.name, tool.argsSummary, tool.version ?? '', tool.status, toolStatusLabel(tool.status), sideEffect, outcome, failure]
    .join(' ')
    .toLowerCase();
}

export function filterToolJournal(tools: readonly RunTool[], filters: ToolJournalFilters): RunTool[] {
  const terms = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matched = tools
    .map((tool, index) => ({ tool, index }))
    .filter(({ tool }) => {
      if (filters.status !== 'all' && tool.status !== filters.status) return false;
      if (filters.sideEffect === 'undeclared') {
        if (tool.sideEffect) return false;
      } else if (filters.sideEffect !== 'all' && tool.sideEffect !== filters.sideEffect) {
        return false;
      }
      if (filters.failure === 'with-failure' && !tool.failure) return false;
      if (filters.failure === 'without-failure' && tool.failure) return false;
      if (terms.length) {
        const haystack = searchText(tool);
        if (!terms.every((term) => haystack.includes(term))) return false;
      }
      return true;
    });
  const compareBySort = (left: RunTool, right: RunTool): number => {
    if (filters.sort === 'started-desc') return compareNumbersMissingLast(left.startedAt, right.startedAt, -1);
    if (filters.sort === 'started-asc') return compareNumbersMissingLast(left.startedAt, right.startedAt, 1);
    if (filters.sort === 'duration-desc') return compareNumbersMissingLast(toolDurationMs(left), toolDurationMs(right), -1);
    if (filters.sort === 'duration-asc') return compareNumbersMissingLast(toolDurationMs(left), toolDurationMs(right), 1);
    return 0;
  };
  matched.sort((left, right) => compareBySort(left.tool, right.tool) || left.index - right.index);
  return matched.map(({ tool }) => tool);
}
