import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { observabilityApi } from '../../observability-api';
import type { ProviderRateLimitItem, ProviderRateLimitView } from '../../observability-types';
import { Notice } from '../settings-common';

function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function ProviderRateLimitRow({ item }: { item: ProviderRateLimitItem }) {
  return (
    <div className="rounded-md border border-border/60 p-3" data-testid={`rate-limit-${item.providerId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{item.providerId}</span>
        <Badge variant={item.coolingDown ? 'destructive' : item.rateLimitHits + item.serverErrorHits > 0 ? 'secondary' : 'outline'}>
          {item.coolingDown ? `冷却中 · ${formatMs(item.retryInMs)} 后可重试` : '当前可用'}
        </Badge>
      </div>
      <p className="mt-1 text-muted-foreground">
        429 命中 <b>{item.rateLimitHits}</b> 次 · 5xx <b>{item.serverErrorHits}</b> 次 · 退避 <b>{item.backoffCount}</b> 次（连续{' '}
        {item.consecutiveBackoffs}）· 最近延迟 {formatMs(item.lastBackoffMs)}
      </p>
      {item.lastError ? <p className="mt-1 break-all text-muted-foreground">最近错误：{item.lastError}</p> : null}
    </div>
  );
}

export default function ProviderRateLimitCard({ refreshToken }: { refreshToken: number }) {
  const [data, setData] = useState<ProviderRateLimitView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await observabilityApi.providerRateLimits());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  return (
    <Card className="settings-card" data-testid="provider-rate-limit-card">
      <CardHeader>
        <CardTitle>供应商限流与退避观测</CardTitle>
        <CardDescription>
          对标 LiteLLM Router Cooldown：实时查看各 Provider 的 429/5xx 命中、指数退避次数、当前冷却延迟与下次可重试时间。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-xs">
        {error ? <Notice ok={false}>限流观测读取失败：{error}</Notice> : null}
        {data?.providers.length ? (
          data.providers.map((item) => <ProviderRateLimitRow key={item.providerId} item={item} />)
        ) : (
          <p className="text-muted-foreground">暂无 429/5xx 退避记录；供应商调用正常或尚未发生限流。</p>
        )}
      </CardContent>
    </Card>
  );
}
