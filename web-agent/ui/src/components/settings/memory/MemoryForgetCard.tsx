import { useEffect, useState } from 'react';
import { ArchiveX, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ForgetQueueReasonWire, ForgetQueueStatusWire, MemoryForgetItemWire, MemoryForgetQueueListWire } from '@/generated/contracts';
import { factConfidencePercent, formatMemoryTime } from '@/memory-format';
import type { MemoryForgetScanInput } from '@/memory-governance-api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

type QueueFilter = ForgetQueueStatusWire | 'all';

interface Props {
  queue: MemoryForgetQueueListWire;
  defaultStaleDays: number;
  busy: boolean;
  onScan: (input: MemoryForgetScanInput) => Promise<boolean>;
  onKeep: (id: string) => Promise<boolean>;
  onForget: (id: string) => Promise<boolean>;
}

const REASON_LABELS: Record<ForgetQueueReasonWire, string> = {
  expired: '已过期',
  low_confidence: '低置信',
  stale: '长期未确认',
};

const STATUS_LABELS: Record<QueueFilter, string> = {
  pending: '待确认',
  all: '全部',
  kept: '已保留',
  forgotten: '已遗忘',
};

const STATUS_VARIANTS: Record<ForgetQueueStatusWire, 'default' | 'secondary' | 'outline'> = {
  pending: 'outline',
  kept: 'secondary',
  forgotten: 'default',
};

function parseStaleDays(raw: string): number | string {
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(value) || value < 1 || value > 3650) return '陈旧天数需为 1 到 3650 的整数';
  return value;
}

function ForgetFilterSelect({ filter, onFilterChange }: { filter: QueueFilter; onFilterChange: (value: QueueFilter) => void }) {
  return (
    <Select value={filter} onValueChange={(value) => onFilterChange(value as QueueFilter)}>
      <SelectTrigger aria-label="遗忘队列筛选" className="w-[120px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(Object.keys(STATUS_LABELS) as QueueFilter[]).map((value) => (
          <SelectItem key={value} value={value}>
            {STATUS_LABELS[value]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ForgetToolbar(props: {
  staleDays: string;
  includeExpired: boolean;
  filter: QueueFilter;
  busy: boolean;
  problem: string | null;
  onStaleDaysChange: (value: string) => void;
  onIncludeExpiredChange: (value: boolean) => void;
  onFilterChange: (value: QueueFilter) => void;
  onScan: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex w-[150px] flex-col gap-1.5">
          <Label htmlFor="memory-forget-stale-days" className="text-xs">
            陈旧天数（1–3650）
          </Label>
          <Input
            id="memory-forget-stale-days"
            type="number"
            min={1}
            max={3650}
            step={1}
            value={props.staleDays}
            disabled={props.busy}
            onChange={(event) => props.onStaleDaysChange(event.target.value)}
          />
        </div>
        <div className="flex h-9 items-center gap-2">
          <Switch
            id="memory-forget-include-expired"
            checked={props.includeExpired}
            disabled={props.busy}
            onCheckedChange={props.onIncludeExpiredChange}
          />
          <Label htmlFor="memory-forget-include-expired">包含已过期记忆</Label>
        </div>
        <Button size="sm" disabled={props.busy} onClick={props.onScan}>
          {props.busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          扫描可遗忘项
        </Button>
        <div className="ml-auto">
          <ForgetFilterSelect filter={props.filter} onFilterChange={props.onFilterChange} />
        </div>
      </div>
      {props.problem && (
        <p className="text-sm text-destructive" role="alert">
          {props.problem}
        </p>
      )}
    </div>
  );
}

function ForgetActions(props: {
  item: MemoryForgetItemWire;
  busy: boolean;
  onKeep: (id: string) => Promise<boolean>;
  onForget: (id: string) => Promise<boolean>;
}) {
  if (props.item.status !== 'pending') return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={props.busy} onClick={() => void props.onKeep(props.item.id)}>
        <ShieldCheck />
        保留 30 天
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="text-destructive hover:text-destructive"
        disabled={props.busy}
        onClick={() => void props.onForget(props.item.id)}
      >
        <ArchiveX />
        遗忘并撤回
      </Button>
    </div>
  );
}

function ForgetRow(props: {
  item: MemoryForgetItemWire;
  busy: boolean;
  onKeep: (id: string) => Promise<boolean>;
  onForget: (id: string) => Promise<boolean>;
}) {
  const { item } = props;
  const timeNote =
    item.status === 'kept'
      ? `保留至 ${formatMemoryTime(item.reviewAt)}`
      : item.status === 'forgotten'
        ? `已于 ${formatMemoryTime(item.forgottenAt ?? item.updatedAt)} 遗忘`
        : `复审时间 ${formatMemoryTime(item.reviewAt)}`;
  return (
    <li
      data-testid={`memory-forget-${item.id}`}
      data-status={item.status}
      className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={STATUS_VARIANTS[item.status]}>{STATUS_LABELS[item.status]}</Badge>
        <Badge variant="secondary">{REASON_LABELS[item.reason]}</Badge>
        <span className="text-[11px] text-muted-foreground">
          建议分数 {factConfidencePercent(item.score)} · {timeNote}
        </span>
      </div>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">{item.factText}</p>
      <ForgetActions item={item} busy={props.busy} onKeep={props.onKeep} onForget={props.onForget} />
    </li>
  );
}

function ForgetList(props: {
  items: MemoryForgetItemWire[];
  filter: QueueFilter;
  busy: boolean;
  onKeep: (id: string) => Promise<boolean>;
  onForget: (id: string) => Promise<boolean>;
}) {
  const visible = props.filter === 'all' ? props.items : props.items.filter((item) => item.status === props.filter);
  if (visible.length === 0) {
    return (
      <Empty className="border border-dashed border-border/70">
        <EmptyHeader>
          <EmptyTitle>没有匹配的遗忘项</EmptyTitle>
          <EmptyDescription>点击「扫描可遗忘项」，按过期、低置信与陈旧天数生成建议；队列只会建议，不会自动遗忘。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {visible.map((item) => (
        <ForgetRow key={item.id} item={item} busy={props.busy} onKeep={props.onKeep} onForget={props.onForget} />
      ))}
    </ul>
  );
}

/** 遗忘队列：按过期、低置信与陈旧天数生成建议，由用户逐条保留或遗忘。 */
export default function MemoryForgetCard({ queue, defaultStaleDays, busy, onScan, onKeep, onForget }: Props) {
  const [staleDays, setStaleDays] = useState(String(defaultStaleDays));
  const [includeExpired, setIncludeExpired] = useState(true);
  const [filter, setFilter] = useState<QueueFilter>('pending');
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setStaleDays(String(defaultStaleDays));
  }, [defaultStaleDays]);

  const scan = async () => {
    const parsed = parseStaleDays(staleDays);
    if (typeof parsed === 'string') return setProblem(parsed);
    setProblem(null);
    await onScan({ staleDays: parsed, includeExpired });
  };

  return (
    <Card data-testid="memory-forget-card">
      <CardHeader>
        <CardTitle>遗忘队列 · {queue.stats.pending} 项待确认</CardTitle>
        <CardDescription>
          按过期、低置信与陈旧天数扫描长期记忆，只生成待确认建议；保留会延后 30
          天复审，遗忘会撤回对应记忆并可从长期记忆列表恢复。已忽略/已遗忘历史共 {queue.stats.kept + queue.stats.forgotten} 项。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ForgetToolbar
          staleDays={staleDays}
          includeExpired={includeExpired}
          filter={filter}
          busy={busy}
          problem={problem}
          onStaleDaysChange={setStaleDays}
          onIncludeExpiredChange={setIncludeExpired}
          onFilterChange={setFilter}
          onScan={() => void scan()}
        />
        <ForgetList items={queue.items} filter={filter} busy={busy} onKeep={onKeep} onForget={onForget} />
      </CardContent>
    </Card>
  );
}
