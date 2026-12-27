import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { observabilityApi } from '../../observability-api';
import type { CacheDiagnosisView } from '../../observability-types';
import { Notice } from '../settings-common';

const ACTION_LABEL: Record<string, string> = { avoidable: '可避免', structural: '结构性变化', expected: '预期写入' };

export default function CacheDiagnosticsCard({ refreshToken }: { refreshToken: number }) {
  const [data, setData] = useState<CacheDiagnosisView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await observabilityApi.cacheDiagnostics());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  return (
    <Card className="settings-card" data-testid="cache-diagnostics-card">
      <CardHeader>
        <CardTitle>提示词缓存失效诊断</CardTitle>
        <CardDescription>
          对标 Anthropic / OpenAI Prompt Caching 优化实践：拆解 tools/system 变更与压缩导致的缓存击穿，定位可直接省钱的优化项。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-xs">
        {error ? <Notice ok={false}>缓存诊断读取失败：{error}</Notice> : null}
        {data?.diagnosis ? (
          <>
            <p>
              共 <b>{data.diagnosis.totalEvents}</b> 次前缀缓存变化，其中可避免 <b>{data.diagnosis.avoidableEvents}</b> 次（
              {data.diagnosis.avoidablePct}%）。
            </p>
            <p className="text-muted-foreground">{data.diagnosis.summary || '当前窗口缓存前缀稳定，无明显可避免失效。'}</p>
            {data.diagnosis.buckets.map((b) => (
              <div key={b.reason} className="rounded-md border border-border/60 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {b.label}（{b.count} 次 · {b.sharePct}%）
                  </span>
                  <Badge variant={b.actionability === 'avoidable' ? 'secondary' : 'outline'}>
                    {ACTION_LABEL[b.actionability] ?? b.actionability}
                  </Badge>
                </div>
                <p className="mt-1 text-muted-foreground">
                  {b.advice}（估算未命中 Token：{b.estimatedUncachedTokens}）
                </p>
              </div>
            ))}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
