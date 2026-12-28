// ui/src/components/RunToolJournal.tsx —— 工具执行记录：多维筛选、计数与详情列表入口。
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { RunTool } from '../run-api';
import {
  DEFAULT_TOOL_JOURNAL_FILTERS,
  filterToolJournal,
  hasActiveToolJournalFilters,
  toolJournalStatusOptions,
  type ToolJournalFilters,
} from '../run-tool-journal';
import RunToolJournalFilters from './RunToolJournalFilters';
import RunToolJournalItem from './RunToolJournalItem';

export default function RunToolJournal({ runId, tools }: { runId: string; tools: RunTool[] }) {
  const [filters, setFilters] = useState<ToolJournalFilters>(DEFAULT_TOOL_JOURNAL_FILTERS);
  const statusOptions = useMemo(() => toolJournalStatusOptions(tools), [tools]);
  const filtered = useMemo(() => filterToolJournal(tools, filters), [tools, filters]);
  const active = hasActiveToolJournalFilters(filters);
  const patch = (next: Partial<ToolJournalFilters>) => setFilters((previous) => ({ ...previous, ...next }));
  const clearFilters = () => setFilters(DEFAULT_TOOL_JOURNAL_FILTERS);
  return (
    <div className="rd-tool-journal flex min-w-0 flex-col gap-2">
      <RunToolJournalFilters
        runId={runId}
        filters={filters}
        statusOptions={statusOptions}
        active={active}
        onPatch={patch}
        onClear={clearFilters}
      />
      <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
        {active ? `显示 ${filtered.length} / 共 ${tools.length} 条` : `共 ${tools.length} 条`}
      </p>
      {tools.length === 0 && <p className="text-sm text-muted-foreground">暂无工具执行记录</p>}
      {tools.length > 0 && filtered.length === 0 && (
        <div className="rd-tool-empty flex flex-wrap items-center gap-2 rounded-md border border-dashed border-input px-3 py-4 text-sm text-muted-foreground">
          <span>没有符合当前筛选条件的工具执行记录。</span>
          <Button variant="outline" size="sm" onClick={clearFilters}>
            清除筛选
          </Button>
        </div>
      )}
      {filtered.length > 0 && (
        <div className="rd-tool-list flex min-w-0 flex-col gap-2">
          {filtered.map((tool) => (
            <RunToolJournalItem key={tool.id} runId={runId} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}
