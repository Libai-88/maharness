import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { observabilityApi } from '../../observability-api';
import type { SubagentCostGroup, SubagentCostView } from '../../observability-types';
import { Notice } from '../settings-common';

function fmtCost(value: number): string {
  return `$${value.toFixed(4)}`;
}

function fmtMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function GroupBlock({ group, maxCost }: { group: SubagentCostGroup; maxCost: number }) {
  const width = maxCost > 0 ? Math.max(4, Math.round((group.costUsd / maxCost) * 100)) : 4;
  return (
    <div className="rounded-md border border-border/60 p-3" data-testid={`subagent-group-${group.groupId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[11px] font-medium">父任务 · {group.groupId}</span>
        <Badge variant="outline">
          {group.calls} 次 · {fmtMs(group.durationMs)} · {fmtCost(group.costUsd)}
        </Badge>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded bg-muted" aria-hidden="true">
        <div className="h-full rounded bg-primary/70" style={{ width: `${width}%` }} />
      </div>
      <p className="mt-1 text-muted-foreground">
        输入 {group.tokensIn} tok · 输出 {group.tokensOut} tok
      </p>
      <ul className="mt-2 flex flex-col gap-1.5 border-l border-border pl-3">
        {group.items.map((item) => (
          <li key={item.id} data-testid={`subagent-item-${item.id}`} className="break-words">
            <span className="mr-1 rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
              {item.kind === 'external' ? `引擎:${item.engineId ?? '?'}` : `子代理:${item.model ?? item.providerId ?? '?'}`}
            </span>
            <span>{item.objective}</span>
            <span className="ml-1 text-muted-foreground">
              · {fmtMs(item.durationMs)} · {fmtCost(item.costUsd)}
              {item.costStatus === 'unknown' ? '（成本未知）' : ''} · {item.status}
              {item.error ? ` · ${item.error}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function SubagentCostCard({ refreshToken }: { refreshToken: number }) {
  const [data, setData] = useState<SubagentCostView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await observabilityApi.subagentCosts());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshToken]);
  const maxCost = Math.max(0, ...(data?.groups.map((group) => group.costUsd) ?? []));
  return (
    <Card className="settings-card" data-testid="subagent-cost-card">
      <CardHeader>
        <CardTitle>子代理与本地引擎成本</CardTitle>
        <CardDescription>
          对标 OpenHands delegation traces 与 Langfuse subagent spans：按父任务树形展示每次委派的耗时、token 与成本，未知成本不伪造为 0。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-xs">
        {error ? <Notice ok={false}>子代理账本读取失败：{error}</Notice> : null}
        {data && data.totalCalls > 0 ? (
          <>
            <p className="text-muted-foreground">
              共 <b>{data.totalCalls}</b> 次 · 总耗时 <b>{fmtMs(data.totalDurationMs)}</b> · 输入 {data.totalTokensIn} tok · 输出{' '}
              {data.totalTokensOut} tok · 合计 <b>{fmtCost(data.totalCostUsd)}</b>
            </p>
            {data.groups.map((group) => (
              <GroupBlock key={group.groupId} group={group} maxCost={maxCost} />
            ))}
          </>
        ) : (
          <p className="text-muted-foreground">暂无子代理或外部引擎调用记录；委派后自动汇总在本卡片。</p>
        )}
      </CardContent>
    </Card>
  );
}
