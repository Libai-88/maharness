import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { DatabaseBackup, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { wave54Api, type AuditRetentionPolicy, type AuditRetentionPreview } from '../../utils/wave54-api';

function RetentionActions(props: { busy: boolean; onPreview: () => void; onSave: () => void; onPrune: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onPreview} data-testid="audit-retention-preview-btn">
        预览清理数量
      </Button>
      <Button size="sm" disabled={props.busy} onClick={props.onSave} data-testid="audit-retention-save">
        <ShieldCheck className="mr-1 size-3.5" />
        保存策略
      </Button>
      <Button size="sm" variant="destructive" disabled={props.busy} onClick={props.onPrune} data-testid="audit-retention-prune">
        立即清理
      </Button>
    </div>
  );
}

function RetentionFormFields(props: { days: number; maxRows: number; onDays: (n: number) => void; onMaxRows: (n: number) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-4">
      <label htmlFor="audit-retention-days-input" className="flex items-center gap-2 text-xs">
        保留天数（0 为不按时间清理）
        <Input
          id="audit-retention-days-input"
          type="number"
          min={0}
          max={3650}
          value={props.days}
          onChange={(e) => props.onDays(Math.max(0, Number(e.target.value) || 0))}
          className="h-8 w-24"
          data-testid="audit-retention-days"
        />
      </label>
      <label htmlFor="audit-retention-max-input" className="flex items-center gap-2 text-xs">
        最大保留条数
        <Input
          id="audit-retention-max-input"
          type="number"
          min={1000}
          max={100000}
          step={1000}
          value={props.maxRows}
          onChange={(e) => props.onMaxRows(Math.max(1000, Number(e.target.value) || 1000))}
          className="h-8 w-28"
          data-testid="audit-retention-max-rows"
        />
      </label>
    </div>
  );
}

function useRetentionSettings() {
  const [days, setDays] = useState(90);
  const [maxRows, setMaxRows] = useState(10000);
  const [preview, setPreview] = useState<AuditRetentionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const policy = (): AuditRetentionPolicy => ({ retentionDays: days, maxRows });
  const refreshPreview = async () => setPreview((await wave54Api.getAuditRetention()).preview);

  useEffect(() => {
    void wave54Api
      .getAuditRetention()
      .then((res) => {
        setDays(res.policy.retentionDays);
        setMaxRows(res.policy.maxRows);
        setPreview(res.preview);
      })
      .catch(() => {});
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const onPreview = () => void run(async () => setPreview((await wave54Api.previewAuditRetention(policy())).preview));
  const onSave = () =>
    void run(async () => {
      await wave54Api.saveAuditRetention(policy());
      await refreshPreview();
      toast.success('审计保留策略已保存并立即生效');
    });
  const onPrune = () => {
    if (!window.confirm(`确认按当前策略立即清理审计日志（预计删除 ${preview?.totalToDelete ?? 0} 条）？`)) return;
    void run(async () => {
      const r = await wave54Api.pruneAuditRetention(policy());
      toast.success(`已清理 ${r.deleted} 条审计日志，剩余 ${r.remaining} 条`);
      await refreshPreview();
    });
  };
  return { days, setDays, maxRows, setMaxRows, preview, busy, onPreview, onSave, onPrune };
}

export default function AuditRetentionCard() {
  const s = useRetentionSettings();
  return (
    <Card data-testid="audit-retention-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <DatabaseBackup className="size-4 text-primary" />
          审计保留策略
        </CardTitle>
        <CardDescription>
          对标 Langfuse 数据保留设置：支持按保留天数与最大行数双阈值自动裁剪授权审计（超龄优先删除，再按最新 N 条截断）。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <RetentionFormFields days={s.days} maxRows={s.maxRows} onDays={s.setDays} onMaxRows={s.setMaxRows} />
        {s.preview && (
          <p className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground" data-testid="audit-retention-preview">
            当前共 {s.preview.totalBefore} 条：预计删除 <strong className="text-foreground">{s.preview.totalToDelete}</strong> 条（超龄{' '}
            {s.preview.byAge}、超上限 {s.preview.byOverflow}），保留 {s.preview.remainingAfter} 条。
          </p>
        )}
        <RetentionActions busy={s.busy} onPreview={s.onPreview} onSave={s.onSave} onPrune={s.onPrune} />
      </CardContent>
    </Card>
  );
}
