// ui/src/components/RunToolJournalFilters.tsx —— 工具执行记录的多维筛选控制区。
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { toolStatusLabel } from '../run-status';
import { TOOL_JOURNAL_SORT_LABELS, TOOL_SIDE_EFFECT_LABELS } from '../run-tool-journal-labels';
import type { ToolJournalFilters, ToolJournalSort } from '../run-tool-journal';

const CONTROL_CLASS =
  'h-8 min-w-0 rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50';

interface FilterSelectProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}

function FilterSelect({ label, value, onChange, children }: FilterSelectProps) {
  return (
    <select aria-label={label} className={CONTROL_CLASS} value={value} onChange={(event) => onChange(event.target.value)}>
      {children}
    </select>
  );
}

interface RunToolJournalFiltersProps {
  runId: string;
  filters: ToolJournalFilters;
  statusOptions: string[];
  active: boolean;
  onPatch: (next: Partial<ToolJournalFilters>) => void;
  onClear: () => void;
}

export default function RunToolJournalFilters({ runId, filters, statusOptions, active, onPatch, onClear }: RunToolJournalFiltersProps) {
  const queryId = `tool-journal-query-${runId}`;
  return (
    <search className="rd-tool-controls flex flex-wrap items-center gap-2" aria-label="工具执行筛选">
      <label className="sr-only" htmlFor={queryId}>
        搜索工具执行记录
      </label>
      <input
        id={queryId}
        type="search"
        className={`${CONTROL_CLASS} min-w-40 flex-1 basis-44`}
        placeholder="搜索名称 / 参数 / 调用 ID / 错误码"
        value={filters.query}
        onChange={(event) => onPatch({ query: event.target.value })}
      />
      <FilterSelect label="按状态筛选" value={filters.status} onChange={(status) => onPatch({ status })}>
        <option value="all">全部状态</option>
        {statusOptions.map((status) => (
          <option key={status} value={status}>
            {toolStatusLabel(status)}
          </option>
        ))}
      </FilterSelect>
      <FilterSelect label="按副作用筛选" value={filters.sideEffect} onChange={(sideEffect) => onPatch({ sideEffect })}>
        <option value="all">全部副作用</option>
        <option value="undeclared">未声明</option>
        {Object.entries(TOOL_SIDE_EFFECT_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </FilterSelect>
      <FilterSelect label="按失败信息筛选" value={filters.failure} onChange={(failure) => onPatch({ failure })}>
        <option value="all">失败信息不限</option>
        <option value="with-failure">有失败信息</option>
        <option value="without-failure">无失败信息</option>
      </FilterSelect>
      <FilterSelect label="工具记录排序" value={filters.sort} onChange={(sort) => onPatch({ sort: sort as ToolJournalSort })}>
        {Object.entries(TOOL_JOURNAL_SORT_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </FilterSelect>
      <Button variant="outline" size="sm" disabled={!active} onClick={onClear}>
        清除筛选
      </Button>
    </search>
  );
}
