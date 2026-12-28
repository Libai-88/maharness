// ui/src/components/backup-center/WorkspaceBackupCard.tsx —— 租户工作区快照、加密归档、定时计划与其它盘归档。
import { useState } from 'react';
import { Archive, Clock, HardDriveDownload, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { workspaceBackupApi } from '../../workspace-backup-api';
import WorkspaceArchiveRow from './WorkspaceArchiveRow';
import WorkspacePlanRow from './WorkspacePlanRow';
import { useBackupAction, useWorkspaceBackup } from './use-workspace-backup';

interface FormState {
  tenantId: string;
  passphrase: string;
  setTenantId: (value: string) => void;
  setPassphrase: (value: string) => void;
}

function BackupHeader({ onRefresh }: { onRefresh: () => void }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 id="workspace-backup-title" className="flex items-center gap-2 text-sm font-semibold">
          <Archive className="size-4" />
          租户工作区备份与加密归档
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          快照 → AES-256-GCM 加密归档（口令 scrypt 或本机主密钥）→
          校验/解密恢复；恢复前自动安全快照。“异地”仅限本机其它盘符或外接目录，不云上传。
        </p>
      </div>
      <Button size="sm" variant="outline" onClick={onRefresh}>
        <RefreshCw />
        刷新
      </Button>
    </div>
  );
}

function CreateControls({
  form,
  busy,
  masterKeyAvailable,
  onSnapshot,
  onArchive,
}: {
  form: FormState;
  busy: string | null;
  masterKeyAvailable: boolean;
  onSnapshot: () => void;
  onArchive: () => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
      <div>
        <Label htmlFor="workspace-tenant" className="text-xs">
          租户 ID
        </Label>
        <Input id="workspace-tenant" className="mt-1 h-8" value={form.tenantId} onChange={(e) => form.setTenantId(e.target.value)} />
      </div>
      <div>
        <Label htmlFor="workspace-passphrase" className="text-xs">
          归档口令（留空用本机主密钥）
        </Label>
        <Input
          id="workspace-passphrase"
          type="password"
          className="mt-1 h-8"
          value={form.passphrase}
          onChange={(e) => form.setPassphrase(e.target.value)}
          placeholder="仅用于本次操作，不落盘"
        />
      </div>
      <div className="flex gap-1.5">
        <Button size="sm" variant="outline" disabled={!!busy || !form.tenantId.trim()} onClick={onSnapshot}>
          {busy === 'snapshot' ? <Loader2 className="animate-spin" /> : <HardDriveDownload />}工作区快照
        </Button>
        <Button size="sm" disabled={!!busy || !form.tenantId.trim() || (!form.passphrase && !masterKeyAvailable)} onClick={onArchive}>
          {busy === 'archive' ? <Loader2 className="animate-spin" /> : <Archive />}加密归档
        </Button>
      </div>
    </div>
  );
}

function PlanControls({
  form,
  busy,
  intervalMinutes,
  keep,
  setIntervalMinutes,
  setKeep,
  onSave,
}: {
  form: FormState;
  busy: string | null;
  intervalMinutes: string;
  keep: string;
  setIntervalMinutes: (value: string) => void;
  setKeep: (value: string) => void;
  onSave: () => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-[auto_auto_auto] sm:items-end">
      <div>
        <Label htmlFor="workspace-interval" className="text-xs">
          间隔（分钟，≥5）
        </Label>
        <Input
          id="workspace-interval"
          type="number"
          min={5}
          className="mt-1 h-8 w-28"
          value={intervalMinutes}
          onChange={(e) => setIntervalMinutes(e.target.value)}
        />
      </div>
      <div>
        <Label htmlFor="workspace-keep" className="text-xs">
          保留份数
        </Label>
        <Input
          id="workspace-keep"
          type="number"
          min={1}
          max={30}
          className="mt-1 h-8 w-24"
          value={keep}
          onChange={(e) => setKeep(e.target.value)}
        />
      </div>
      <Button size="sm" disabled={!!busy || !form.tenantId.trim()} onClick={onSave}>
        {busy === 'plan' ? <Loader2 className="animate-spin" /> : <Clock />}保存计划
      </Button>
    </div>
  );
}

function useWorkspaceCardState() {
  const { data, loading, error, load } = useWorkspaceBackup();
  const { busy, run } = useBackupAction(load);
  const [tenantId, setTenantId] = useState('default');
  const [passphrase, setPassphrase] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState('60');
  const [keep, setKeep] = useState('5');
  const form: FormState = { tenantId, passphrase, setTenantId, setPassphrase };
  const snapshot = () =>
    void run('snapshot', async () => {
      await workspaceBackupApi.snapshot(tenantId.trim());
      return '已创建工作区快照';
    });
  const archive = () =>
    void run('archive', async () => {
      const res = await workspaceBackupApi.archive(tenantId.trim(), passphrase || undefined);
      return `已生成加密归档 ${res.file.split(/[\\/]/).pop()}（${res.entryCount} 文件）`;
    });
  const savePlan = () =>
    void run('plan', async () => {
      const plan = await workspaceBackupApi.savePlan({
        tenantId: tenantId.trim(),
        intervalMinutes: Number(intervalMinutes),
        keep: Number(keep),
        enabled: true,
      });
      return `已保存备份计划（每 ${plan.intervalMinutes} 分钟，保留 ${plan.keep} 份）`;
    });
  return { data, loading, error, load, form, busy, intervalMinutes, keep, setIntervalMinutes, setKeep, snapshot, archive, savePlan };
}

function ArchivedList({
  data,
  form,
  load,
}: {
  data: NonNullable<ReturnType<typeof useWorkspaceBackup>['data']>;
  form: FormState;
  load: () => Promise<void>;
}) {
  const rows = Object.entries(data.archivesByTenant).flatMap(([tenant, list]) => list.map((archive) => ({ tenant, archive })));
  return (
    <div className="mt-4 space-y-2">
      <div className="text-xs font-medium">加密归档（{rows.length}）</div>
      {rows.length === 0 ? (
        <div className="text-xs text-muted-foreground">暂无加密归档。</div>
      ) : (
        <ul className="space-y-2">
          {rows.map(({ tenant, archive }) => (
            <WorkspaceArchiveRow key={archive.file} archive={archive} tenantId={tenant} passphrase={form.passphrase} onChanged={load} />
          ))}
        </ul>
      )}
      <div className="text-xs text-muted-foreground" data-testid="workspace-backup-counts">
        工作区快照 {data.backups.length} 份 · 备份计划 {data.plans.length} 个
      </div>
    </div>
  );
}

function PlanList({ data, load }: { data: NonNullable<ReturnType<typeof useWorkspaceBackup>['data']>; load: () => Promise<void> }) {
  if (data.plans.length === 0) return <div className="text-xs text-muted-foreground">暂无定时计划；应用内调度器每 30 秒检查到期计划。</div>;
  return (
    <ul className="space-y-2">
      {data.plans.map((plan) => (
        <WorkspacePlanRow key={plan.id} plan={plan} onChanged={load} />
      ))}
    </ul>
  );
}

export default function WorkspaceBackupCard() {
  const state = useWorkspaceCardState();
  if (state.loading) return <div className="rounded-xl border border-border/60 p-4 text-sm text-muted-foreground">正在加载工作区备份…</div>;
  if (state.error || !state.data) {
    return (
      <div className="rounded-xl border border-border/60 p-4 text-sm" data-testid="workspace-backup-card">
        <div className="font-medium">租户工作区备份</div>
        <div className="mt-1 text-muted-foreground">服务不可用：{state.error}</div>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => void state.load()}>
          <RefreshCw />
          重试
        </Button>
      </div>
    );
  }
  const { data } = state;
  return (
    <section
      className="rounded-xl border border-border/60 p-4"
      data-testid="workspace-backup-card"
      aria-labelledby="workspace-backup-title"
    >
      <BackupHeader onRefresh={() => void state.load()} />
      <div className="mt-3 space-y-2">
        <CreateControls
          form={state.form}
          busy={state.busy}
          masterKeyAvailable={data.masterKeyAvailable}
          onSnapshot={state.snapshot}
          onArchive={state.archive}
        />
        {!data.masterKeyAvailable && !state.form.passphrase ? (
          <p className="text-xs text-amber-600">本机主密钥未就绪：口令留空时无法创建加密归档或执行定时计划；填写口令即可。</p>
        ) : null}
      </div>
      <ArchivedList data={data} form={state.form} load={state.load} />
      <div className="mt-4 space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-medium">
          <Clock className="size-3.5" />
          应用内定时备份计划（主密钥加密 + 保留裁剪）
        </div>
        <PlanControls
          form={state.form}
          busy={state.busy}
          intervalMinutes={state.intervalMinutes}
          keep={state.keep}
          setIntervalMinutes={state.setIntervalMinutes}
          setKeep={state.setKeep}
          onSave={state.savePlan}
        />
        <PlanList data={data} load={state.load} />
      </div>
    </section>
  );
}
