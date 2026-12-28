// ui/src/components/backup-center/BackupCenterSection.tsx —— 设置「备份与恢复」分类入口与交互编排。
import { useState } from 'react';
import { Loader2, Plus, RefreshCw } from 'lucide-react';
import type { MaintenanceBackup } from '../../generated/contracts';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Notice, SettingsHeading } from '../settings-common';
import BackupHealthCard from './BackupHealthCard';
import BackupHistoryCard from './BackupHistoryCard';
import BackupListCard from './BackupListCard';
import StorageUsageCard from './StorageUsageCard';
import WorkspaceBackupCard from './WorkspaceBackupCard';
import { formatBytes } from './backup-format';
import { useBackupCenter } from './use-backup-center';

type ConfirmTarget = { kind: 'restore' | 'delete'; backup: MaintenanceBackup };
type BackupCenterState = ReturnType<typeof useBackupCenter>;

function ConfirmCopy({ target }: { target: ConfirmTarget }) {
  if (target.kind === 'delete') {
    return (
      <AlertDialogDescription>
        将永久删除备份 <span className="break-all font-mono text-foreground">{target.backup.name}</span>（
        {formatBytes(target.backup.sizeBytes)}）。该操作不可撤销；被待生效恢复计划引用或作为最后一份可用备份时会被拒绝。
      </AlertDialogDescription>
    );
  }
  return (
    <AlertDialogDescription>
      将先校验备份 <span className="break-all font-mono text-foreground">{target.backup.name}</span>
      、创建当前库的恢复前安全快照，然后暂存恢复计划。当前运行数据不会立刻变化；下次启动应用后才会再次校验并原子替换主库。
      若重启时校验失败，会隔离恢复计划并保留原库。
    </AlertDialogDescription>
  );
}

function ConfirmDialog({
  target,
  onClose,
  onConfirm,
}: {
  target: ConfirmTarget | null;
  onClose: () => void;
  onConfirm: (target: ConfirmTarget) => void;
}) {
  return (
    <AlertDialog open={target !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent size="sm">
        {target ? (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{target.kind === 'delete' ? '删除这份数据库备份？' : '暂存恢复数据库备份？'}</AlertDialogTitle>
              <ConfirmCopy target={target} />
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction variant={target.kind === 'delete' ? 'destructive' : 'default'} onClick={() => onConfirm(target)}>
                {target.kind === 'delete' ? '确认删除' : '暂存恢复'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function LoadingBlocks() {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label="正在加载备份状态">
      <Skeleton className="h-56 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

function BackupHeader({ center }: { center: BackupCenterState }) {
  const busy = center.activeAction !== null;
  const createBusy = center.activeAction === 'create';
  return (
    <SettingsHeading
      index="09"
      title="备份与恢复"
      description="本机 SQLite 数据库热备份、完整性校验、下载、暂存恢复与数据目录占用；恢复在下次启动原子生效并保留恢复前安全快照。"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={center.refresh} disabled={center.loading || center.refreshing || busy}>
          <RefreshCw className={center.refreshing ? 'animate-spin' : ''} aria-hidden="true" />
          {center.refreshing ? '刷新中…' : '刷新状态'}
        </Button>
        <Button size="sm" onClick={center.createBackup} disabled={center.loading || busy}>
          {createBusy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
          {createBusy ? '备份中…' : '立即备份'}
        </Button>
      </div>
    </SettingsHeading>
  );
}

function BackupFeedback({ center }: { center: BackupCenterState }) {
  return (
    <>
      {center.actionError ? (
        <Notice ok={false}>
          <span className="break-words">操作失败：{center.actionError}</span>
          <Button variant="outline" size="sm" className="ml-2" onClick={() => center.setActionError(null)}>
            关闭
          </Button>
        </Notice>
      ) : null}
      {center.refreshError && center.status ? (
        <Notice ok={false}>
          状态刷新失败：{center.refreshError}
          <Button variant="outline" size="sm" className="ml-2" onClick={center.refresh}>
            重试
          </Button>
        </Notice>
      ) : null}
      {!center.status && !center.loading && center.refreshError ? (
        <Notice ok={false}>
          备份状态读取失败：{center.refreshError}
          <Button variant="outline" size="sm" className="ml-2" onClick={center.refresh}>
            重试
          </Button>
        </Notice>
      ) : null}
    </>
  );
}

function BackupCards({
  center,
  onRestore,
  onDelete,
}: {
  center: BackupCenterState;
  onRestore: (backup: MaintenanceBackup) => void;
  onDelete: (backup: MaintenanceBackup) => void;
}) {
  if (!center.status) return center.loading ? <LoadingBlocks /> : null;
  return (
    <>
      <BackupHealthCard status={center.status} activeAction={center.activeAction} onCancelRestore={center.cancelRestore} />
      <BackupListCard
        backups={center.status.backups}
        pendingRestore={center.status.pendingRestore}
        activeAction={center.activeAction}
        verifyResults={center.verifyResults}
        onVerify={center.verifyBackup}
        onDownload={center.downloadBackup}
        onRestore={onRestore}
        onDelete={onDelete}
      />
      <StorageUsageCard storage={center.status.storage} database={center.status.database} />
      <BackupHistoryCard migrationBackups={center.status.migrationBackups} restoreHistory={center.status.restoreHistory} />
      <WorkspaceBackupCard />
    </>
  );
}

export default function BackupCenterSection() {
  const center = useBackupCenter();
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const handleConfirm = (target: ConfirmTarget) => {
    setConfirmTarget(null);
    if (target.kind === 'restore') center.stageRestore(target.backup.name);
    else center.deleteBackup(target.backup.name);
  };
  return (
    <div className="settings-advanced flex flex-col gap-5" data-testid="backup-center">
      <BackupHeader center={center} />
      <BackupFeedback center={center} />
      <BackupCards
        center={center}
        onRestore={(backup) => setConfirmTarget({ kind: 'restore', backup })}
        onDelete={(backup) => setConfirmTarget({ kind: 'delete', backup })}
      />
      <ConfirmDialog target={confirmTarget} onClose={() => setConfirmTarget(null)} onConfirm={handleConfirm} />
    </div>
  );
}
