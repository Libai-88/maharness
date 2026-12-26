import { Plus, Search, Trash2 } from 'lucide-react';
import type { MemoryFactFilterWire, MemoryStatsWire } from '@/generated/contracts';
import { MEMORY_FILTER_LABELS } from '@/memory-format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

interface Props {
  query: string;
  filter: MemoryFactFilterWire;
  stats?: MemoryStatsWire;
  busy: boolean;
  creating: boolean;
  onQueryChange: (value: string) => void;
  onFilterChange: (value: MemoryFactFilterWire) => void;
  onToggleCreate: () => void;
  onRequestCleanup: () => void;
}

const FILTERS: MemoryFactFilterWire[] = ['all', 'active', 'pinned', 'expired', 'revoked'];

export default function MemoryFactFilters({
  query,
  filter,
  stats,
  busy,
  creating,
  onQueryChange,
  onFilterChange,
  onToggleCreate,
  onRequestCleanup,
}: Props) {
  const pending = (stats?.expired ?? 0) + (stats?.revoked ?? 0);
  const atLimit = stats ? stats.total >= stats.limits.factsPerTenant : false;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="搜索长期记忆"
            placeholder="搜索记忆内容…"
            className="pl-8"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </div>
        <Select value={filter} onValueChange={(value) => onFilterChange(value as MemoryFactFilterWire)}>
          <SelectTrigger aria-label="记忆筛选" className="w-[132px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FILTERS.map((value) => (
              <SelectItem key={value} value={value}>
                {MEMORY_FILTER_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" onClick={onToggleCreate} disabled={busy || (atLimit && !creating)}>
          <Plus />
          {creating ? '收起新建' : '新建记忆'}
        </Button>
        <Button size="sm" variant="outline" onClick={onRequestCleanup} disabled={busy || pending === 0}>
          <Trash2 />
          清理过期与撤回{pending > 0 ? `（${pending}）` : ''}
        </Button>
      </div>
      {atLimit && (
        <p className="text-xs text-muted-foreground">
          已达到 {stats?.limits.factsPerTenant} 条记忆上限；删除旧记忆或清理过期与已撤回条目后再新建。
        </p>
      )}
    </div>
  );
}
