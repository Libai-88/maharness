import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { securityCenterApi } from '../../security-api';
import type { AuditPage, AuditQueryParams, SecurityCenter } from '../../security-types';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import AuditFilters, { type AuditDraft } from './AuditFilters';
import AuditTable from './AuditTable';

const EMPTY_DRAFT: AuditDraft = { q: '', outcome: '', capability: '', range: 'all' };
const PAGE_SIZE = 25;
const RANGE_MS: Record<string, number> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000 };

function buildQuery(draft: AuditDraft, offset: number, limit = PAGE_SIZE): AuditQueryParams {
  const windowMs = RANGE_MS[draft.range];
  return {
    q: draft.q.trim() || undefined,
    outcome: draft.outcome || undefined,
    capability: draft.capability || undefined,
    ...(windowMs ? { from: Date.now() - windowMs } : {}),
    limit,
    offset,
  };
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function useAuditLog() {
  const [draft, setDraft] = useState<AuditDraft>(EMPTY_DRAFT);
  const [applied, setApplied] = useState<AuditDraft>(EMPTY_DRAFT);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<AuditPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);
  const load = useCallback(async (query: AuditQueryParams) => {
    setLoading(true);
    setError(null);
    try {
      const data = await securityCenterApi.audit(query);
      setPage({ events: data?.events ?? [], total: data?.total ?? 0, limit: data?.limit ?? PAGE_SIZE, offset: data?.offset ?? 0 });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load(buildQuery(applied, offset));
  }, [applied, offset, load]);
  const submit = () => {
    setOffset(0);
    setApplied({ ...draft });
  };
  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setOffset(0);
    setApplied({ ...EMPTY_DRAFT });
  };
  const exportAudit = async (format: 'csv' | 'json') => {
    setExporting(format);
    try {
      const file = await securityCenterApi.exportAudit(buildQuery(applied, 0, 500), format);
      downloadBlob(file.blob, file.filename);
      toast.success(`已导出 ${format.toUpperCase()} 审计文件`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(null);
    }
  };
  return {
    draft,
    setDraft,
    page,
    loading,
    error,
    exporting,
    submit,
    reset,
    exportAudit,
    retry: () => load(buildQuery(applied, offset)),
    setOffset,
  };
}

function AuditSummary({ stats }: { stats: SecurityCenter['audit'] | undefined }) {
  const counts = stats?.byOutcome;
  return (
    <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
      <span className="rounded-md border border-border/70 px-2 py-1">累计 {stats?.total ?? 0} 条</span>
      <span className="rounded-md border border-border/70 px-2 py-1">24 小时 {stats?.last24h ?? 0} 条</span>
      <span className="rounded-md border border-border/70 px-2 py-1">放行 {counts?.granted ?? 0}</span>
      <span className="rounded-md border border-border/70 px-2 py-1">拒绝 {counts?.denied ?? 0}</span>
      <span className="rounded-md border border-border/70 px-2 py-1">连接 {counts?.connected ?? 0}</span>
      <span className="rounded-md border border-border/70 px-2 py-1">断开 {counts?.disconnected ?? 0}</span>
    </div>
  );
}

export default function AuditLogCard({ stats }: { stats: SecurityCenter['audit'] | undefined }) {
  const { draft, setDraft, page, loading, error, exporting, submit, reset, exportAudit, retry, setOffset } = useAuditLog();
  return (
    <Card className="settings-card" id="security-audit" data-testid="security-audit">
      <CardHeader>
        <p className="settings-form-kicker">授权审计</p>
        <CardTitle>授权与敏感操作记录</CardTitle>
        <CardDescription>
          记录 API 鉴权、SSE 生命周期、审批、工作区授权、Provider 与密钥操作（只含对象与结果摘要，绝不含凭据明文）。支持筛选、分页与 CSV /
          JSON 导出。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <AuditSummary stats={stats} />
        <AuditFilters
          draft={draft}
          capabilities={stats?.capabilities ?? []}
          loading={loading}
          exporting={exporting}
          onChange={setDraft}
          onSubmit={submit}
          onReset={reset}
          onExport={(format) => void exportAudit(format)}
        />
        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            <span>审计读取失败：{error}</span>
            <Button size="sm" variant="outline" onClick={() => void retry()}>
              重试
            </Button>
          </div>
        ) : null}
        <AuditTable page={page} loading={loading} onPage={setOffset} />
      </CardContent>
    </Card>
  );
}
