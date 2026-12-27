// ui/src/components/backup-center/use-backup-center.ts —— 备份恢复中心状态加载与单飞动作门闩。
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { backupApi } from '../../backup-api';
import type { MaintenanceBackupVerify, MaintenanceDbStatus } from '../../generated/contracts';
import { triggerBackupDownload } from './backup-download';
import { errorMessage } from './backup-format';

interface StatusState {
  status: MaintenanceDbStatus | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
}

function useBackupStatus() {
  const [state, setState] = useState<StatusState>({ status: null, loading: true, refreshing: false, error: null });
  const seqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );
  const load = useCallback(async (initial = false) => {
    const seq = ++seqRef.current;
    setState((prev) => ({ ...prev, ...(initial ? { loading: true } : { refreshing: true }) }));
    try {
      const status = await backupApi.status();
      if (!mountedRef.current || seq !== seqRef.current) return;
      setState({ status, loading: false, refreshing: false, error: null });
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setState((prev) => ({ ...prev, loading: false, refreshing: false, error: errorMessage(error) }));
    }
  }, []);
  useEffect(() => {
    void load(true);
  }, [load]);
  return { ...state, load, mountedRef };
}

type RunAction = <T>(key: string, work: () => Promise<T>, onSuccess: (result: T) => string | undefined) => Promise<void>;

type MountedRef = { current: boolean };

function useBackupRun(load: (initial?: boolean) => Promise<void>, mountedRef: MountedRef) {
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const activeRef = useRef(false);
  const runAction = useCallback(
    async <T>(key: string, work: () => Promise<T>, onSuccess: (result: T) => string | undefined): Promise<void> => {
      if (activeRef.current) return;
      activeRef.current = true;
      if (mountedRef.current) {
        setActiveAction(key);
        setActionError(null);
      }
      try {
        const result = await work();
        if (!mountedRef.current) return;
        const message = onSuccess(result);
        if (message) toast.success(message);
        await load();
      } catch (error) {
        if (!mountedRef.current) return;
        const message = errorMessage(error);
        setActionError(message);
        toast.error(message);
      } finally {
        activeRef.current = false;
        if (mountedRef.current) setActiveAction(null);
      }
    },
    [load, mountedRef],
  );
  return { activeAction, actionError, setActionError, runAction };
}

function useLifecycleActions(runAction: RunAction) {
  const createBackup = useCallback(() => {
    void runAction(
      'create',
      () => backupApi.create(),
      (result) => `已创建人工备份 ${result.name}`,
    );
  }, [runAction]);
  const downloadBackup = useCallback(
    (name: string) => {
      void runAction(
        `download:${name}`,
        () => backupApi.download(name),
        (file) => {
          triggerBackupDownload(file.blob, file.filename);
          return `已开始下载 ${name}`;
        },
      );
    },
    [runAction],
  );
  const stageRestore = useCallback(
    (name: string) => {
      void runAction(
        `stage:${name}`,
        () => backupApi.stageRestore(name),
        () => `已暂存恢复 ${name}，重启应用后生效`,
      );
    },
    [runAction],
  );
  const cancelRestore = useCallback(() => {
    void runAction(
      'cancel-restore',
      () => backupApi.cancelRestore(),
      () => '已取消待生效的恢复计划',
    );
  }, [runAction]);
  return { createBackup, downloadBackup, stageRestore, cancelRestore };
}

function useVerifyAndDeleteActions(runAction: RunAction, mountedRef: MountedRef, setActionError: (value: string | null) => void) {
  const [verifyResults, setVerifyResults] = useState<Record<string, MaintenanceBackupVerify>>({});
  const verifyBackup = useCallback(
    (name: string) => {
      void runAction(
        `verify:${name}`,
        () => backupApi.verify(name),
        (result) => {
          if (!mountedRef.current) return undefined;
          setVerifyResults((prev) => ({ ...prev, [name]: result }));
          if (result.ok) return `备份校验通过：${name}`;
          const message = `备份校验未通过：${result.issues.join('；') || '未知错误'}`;
          setActionError(message);
          toast.error(message);
          return undefined;
        },
      );
    },
    [runAction, mountedRef, setActionError],
  );
  const deleteBackup = useCallback(
    (name: string) => {
      void runAction(
        `delete:${name}`,
        () => backupApi.remove(name),
        () => {
          setVerifyResults((prev) => {
            const next = { ...prev };
            delete next[name];
            return next;
          });
          return `已删除备份 ${name}`;
        },
      );
    },
    [runAction],
  );
  return { verifyResults, verifyBackup, deleteBackup };
}

function useBackupActions(load: (initial?: boolean) => Promise<void>, mountedRef: MountedRef) {
  const { activeAction, actionError, setActionError, runAction } = useBackupRun(load, mountedRef);
  const lifecycle = useLifecycleActions(runAction);
  const verified = useVerifyAndDeleteActions(runAction, mountedRef, setActionError);
  return { activeAction, actionError, setActionError, ...verified, ...lifecycle };
}

export function useBackupCenter() {
  const { status, loading, refreshing, error, load, mountedRef } = useBackupStatus();
  const actions = useBackupActions(load, mountedRef);
  const refresh = useCallback(() => {
    void load(false);
  }, [load]);
  return { status, loading, refreshing, refreshError: error, refresh, ...actions };
}
