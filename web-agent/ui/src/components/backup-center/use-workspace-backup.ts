// ui/src/components/backup-center/use-workspace-backup.ts —— 工作区备份卡片的数据加载与单飞动作。
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { workspaceBackupApi, type WorkspaceOverview } from '../../workspace-backup-api';

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useWorkspaceBackup() {
  const [data, setData] = useState<WorkspaceOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await workspaceBackupApi.overview());
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, loading, error, load };
}

export function useBackupAction(onDone: () => Promise<void>) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async (key: string, work: () => Promise<string>) => {
      setBusy(key);
      try {
        toast.success(await work());
        await onDone();
      } catch (error) {
        toast.error(errorText(error));
      } finally {
        setBusy(null);
      }
    },
    [onDone],
  );
  return { busy, run };
}
