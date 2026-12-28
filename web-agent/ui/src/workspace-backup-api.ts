// ui/src/workspace-backup-api.ts —— 租户工作区备份/加密归档/定时计划 API 客户端。
import { api } from './http';

export interface WorkspaceSnapshot {
  dir: string;
  manifest: { tenantId: string; createdAt: number; bytes: number; files: number };
}

export interface WorkspaceArchive {
  name: string;
  file: string;
  bytes: number;
  mtimeMs: number;
}

export interface WorkspacePlanRun {
  at: number;
  status: 'ok' | 'error';
  archive?: string;
  error?: string;
  pruned?: number;
}

export interface WorkspacePlan {
  id: string;
  tenantId: string;
  intervalMinutes: number;
  keep: number;
  enabled: boolean;
  nextRunAt: number;
  lastRunAt?: number;
  lastStatus?: 'ok' | 'error';
  lastArchive?: string;
  lastError?: string;
  history: WorkspacePlanRun[];
}

export interface WorkspaceOverview {
  backups: WorkspaceSnapshot['manifest'][];
  plans: WorkspacePlan[];
  archivesByTenant: Record<string, WorkspaceArchive[]>;
  masterKeyAvailable: boolean;
  backupRoot: string;
  archiveRoot: string;
}

export interface ArchiveVerifyResult {
  ok: true;
  header: { tenantId: string; createdAt: number; kdf: string; files: number; bytes: number };
  entryCount: number;
  bytes: number;
  sha256: string;
}

export interface ArchiveRestorePlan {
  ok: true;
  tenantId: string;
  target: string;
  targetExists: boolean;
  requiresSafetySnapshot: boolean;
  entryCount: number;
  bytes: number;
  warnings: string[];
}

export interface ArchiveRestoreResult {
  target: string;
  tenantId: string;
  safetyBackup?: string;
  restoredFiles: number;
}

const BASE = '/api/maintenance/workspaces';
const LONG = 120_000;
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const normalizeOverview = (raw: Partial<WorkspaceOverview> | null | undefined): WorkspaceOverview => ({
  backups: list(raw?.backups),
  plans: list(raw?.plans),
  archivesByTenant: raw?.archivesByTenant && typeof raw.archivesByTenant === 'object' ? raw.archivesByTenant : {},
  masterKeyAvailable: Boolean(raw?.masterKeyAvailable),
  backupRoot: typeof raw?.backupRoot === 'string' ? raw.backupRoot : '',
  archiveRoot: typeof raw?.archiveRoot === 'string' ? raw.archiveRoot : '',
});
const post = <T>(path: string, body: Record<string, unknown>): Promise<T> =>
  api<T>(`${BASE}${path}`, { method: 'POST', body: JSON.stringify(body), timeoutMs: LONG });

export const workspaceBackupApi = {
  overview: async () => normalizeOverview(await api<Partial<WorkspaceOverview>>(BASE, { timeoutMs: 30_000 })),
  snapshot: (tenantId: string) => post<WorkspaceSnapshot>('/snapshot', { tenantId }),
  archive: (tenantId: string, passphrase?: string) =>
    post<ArchiveVerifyResult & { file: string; tenantId: string }>('/archive', { tenantId, ...(passphrase ? { passphrase } : {}) }),
  verify: (file: string, passphrase?: string) =>
    post<ArchiveVerifyResult>('/archives/verify', { file, ...(passphrase ? { passphrase } : {}) }),
  restorePlan: (file: string, tenantId: string, passphrase?: string) =>
    post<ArchiveRestorePlan>('/archives/restore-plan', { file, tenantId, ...(passphrase ? { passphrase } : {}) }),
  restore: (file: string, tenantId: string, passphrase?: string) =>
    post<ArchiveRestoreResult>('/archives/restore', { file, tenantId, confirm: true, ...(passphrase ? { passphrase } : {}) }),
  copy: (file: string, targetDir: string) =>
    post<{ file: string; targetDir: string; sha256: string; bytes: number }>('/archives/copy', { file, targetDir }),
  savePlan: (plan: { tenantId: string; intervalMinutes: number; keep: number; enabled?: boolean }) => post<WorkspacePlan>('/plans', plan),
  deletePlan: (id: string) => api<{ ok: boolean }>(`${BASE}/plans/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runPlan: (id: string) =>
    post<{ archive: string; pruned: number; bytes: number; files: number }>(`/plans/${encodeURIComponent(id)}/run`, {}),
};
