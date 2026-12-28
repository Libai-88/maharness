// ui/src/components/backup-center/WorkspaceArchiveRow.tsx —— 单份加密归档的校验、恢复预览/确认恢复与其它盘复制。
import { useState } from 'react';
import { Copy, FileCheck2, HardDriveDownload, Loader2, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { workspaceBackupApi, type ArchiveRestorePlan, type WorkspaceArchive } from '../../workspace-backup-api';
import { formatBytes } from './backup-format';
import { useBackupAction } from './use-workspace-backup';

function RestorePlanBox({ plan }: { plan: ArchiveRestorePlan }) {
  return (
    <div className="mt-2 rounded-md bg-muted/50 p-2 text-xs" data-testid="workspace-restore-plan">
      <div>
        目标：{plan.target}（{plan.targetExists ? '覆盖前自动安全快照' : '目标尚不存在'}）
      </div>
      {plan.warnings.map((warning) => (
        <div key={warning} className="text-amber-600 dark:text-amber-400">
          ⚠ {warning}
        </div>
      ))}
    </div>
  );
}

function ArchiveActionButtons({
  busy,
  hasPlan,
  onVerify,
  onPreview,
  onRestore,
}: {
  busy: string | null;
  hasPlan: boolean;
  onVerify: () => void;
  onPreview: () => void;
  onRestore: () => void;
}) {
  const spin = (key: string) => (busy === key ? <Loader2 className="animate-spin" /> : null);
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button size="sm" variant="outline" onClick={onVerify} disabled={!!busy}>
        {spin('verify') ?? <FileCheck2 />}校验
      </Button>
      <Button size="sm" variant="outline" onClick={onPreview} disabled={!!busy}>
        {spin('plan') ?? <RotateCcw />}恢复预览
      </Button>
      <Button size="sm" variant="outline" onClick={onRestore} disabled={!!busy || !hasPlan}>
        {spin('restore') ?? <HardDriveDownload />}确认恢复
      </Button>
    </div>
  );
}

function ArchiveCopyRow({
  busy,
  targetDir,
  setTargetDir,
  onCopy,
}: {
  busy: string | null;
  targetDir: string;
  setTargetDir: (value: string) => void;
  onCopy: () => void;
}) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Input
        className="h-8 min-w-48 flex-1 text-xs"
        placeholder="复制到本机其它盘符/外接目录，例如 D:\\maharness-offsite"
        value={targetDir}
        onChange={(event) => setTargetDir(event.target.value)}
        aria-label="其它盘归档目录"
      />
      <Button size="sm" variant="outline" onClick={onCopy} disabled={!!busy}>
        {busy === 'copy' ? <Loader2 className="animate-spin" /> : <Copy />}复制到其它盘
      </Button>
    </div>
  );
}

function useArchiveActions(archive: WorkspaceArchive, tenantId: string, passphrase: string, onChanged: () => Promise<void>) {
  const { busy, run } = useBackupAction(onChanged);
  const [plan, setPlan] = useState<ArchiveRestorePlan | null>(null);
  const [targetDir, setTargetDir] = useState('');
  const secret = passphrase || undefined;
  const verify = () =>
    run('verify', async () => {
      const res = await workspaceBackupApi.verify(archive.file, secret);
      return `校验通过：${res.entryCount} 个文件，SHA-256 ${res.sha256.slice(0, 12)}…`;
    });
  const preview = () =>
    run('plan', async () => {
      const res = await workspaceBackupApi.restorePlan(archive.file, tenantId, secret);
      setPlan(res);
      return `恢复预览就绪：${res.entryCount} 个文件`;
    });
  const restore = () =>
    run('restore', async () => {
      const res = await workspaceBackupApi.restore(archive.file, tenantId, secret);
      setPlan(null);
      return `已恢复 ${res.restoredFiles} 个文件${res.safetyBackup ? '，已保留恢复前安全快照' : ''}`;
    });
  const copy = () =>
    run('copy', async () => {
      if (!targetDir.trim()) throw new Error('请先填写本机其它盘符或外接目录的绝对路径');
      const res = await workspaceBackupApi.copy(archive.file, targetDir.trim());
      return `已复制到 ${res.targetDir}（SHA-256 ${res.sha256.slice(0, 12)}…）`;
    });
  return { busy, plan, setTargetDir, targetDir, verify, preview, restore, copy };
}

export default function WorkspaceArchiveRow({
  archive,
  tenantId,
  passphrase,
  onChanged,
}: {
  archive: WorkspaceArchive;
  tenantId: string;
  passphrase: string;
  onChanged: () => Promise<void>;
}) {
  const actions = useArchiveActions(archive, tenantId, passphrase, onChanged);
  return (
    <li className="rounded-lg border border-border/60 p-3" data-testid={`workspace-archive-${archive.name}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-mono text-xs">{archive.name}</div>
          <div className="text-xs text-muted-foreground">
            {formatBytes(archive.bytes)} · {new Date(archive.mtimeMs).toLocaleString('zh-CN')}
          </div>
        </div>
        <ArchiveActionButtons
          busy={actions.busy}
          hasPlan={actions.plan !== null}
          onVerify={actions.verify}
          onPreview={actions.preview}
          onRestore={actions.restore}
        />
      </div>
      {actions.plan ? <RestorePlanBox plan={actions.plan} /> : null}
      <ArchiveCopyRow busy={actions.busy} targetDir={actions.targetDir} setTargetDir={actions.setTargetDir} onCopy={actions.copy} />
    </li>
  );
}
