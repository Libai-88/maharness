// ui/src/components/coding/CodingSessionFilters.tsx —— 会话侧栏的搜索与状态筛选。
import { Search, X } from 'lucide-react';

export type CodingSessionStatusFilter = 'all' | 'active' | 'merged';

interface Props {
  query: string;
  status: CodingSessionStatusFilter;
  onQueryChange: (value: string) => void;
  onStatusChange: (value: CodingSessionStatusFilter) => void;
}

export default function CodingSessionFilters({ query, status, onQueryChange, onStatusChange }: Props) {
  return (
    <div className="flex flex-col gap-1.5 px-1 pb-1.5 pt-1">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          aria-label="搜索编码会话"
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="搜索标题、分支或轮次目标"
          className="h-8 w-full rounded-lg border border-border bg-background pl-7 pr-7 text-xs outline-none placeholder:text-[11px] placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
        />
        {query && (
          <button
            type="button"
            aria-label="清除搜索"
            onClick={() => onQueryChange('')}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <select
        aria-label="按状态筛选编码会话"
        value={status}
        onChange={(event) => onStatusChange(event.target.value as CodingSessionStatusFilter)}
        className="h-7 w-full rounded-lg border border-border bg-background px-2 text-[11px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <option value="all">全部状态</option>
        <option value="active">进行中</option>
        <option value="merged">已合并</option>
      </select>
    </div>
  );
}
