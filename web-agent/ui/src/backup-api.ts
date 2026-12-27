// ui/src/backup-api.ts —— 备份恢复中心 API 客户端（独立文件，避免 api.ts 基线增长）。
import { api, authHeaders } from './http';
import type {
  MaintenanceBackupCreateResponse,
  MaintenanceBackupVerify,
  MaintenanceDbStatus,
  MaintenanceRestoreCancelResponse,
  MaintenanceRestoreStageResponse,
} from './generated/contracts';

const backupPath = (name: string) => `/api/maintenance/db/backups/${encodeURIComponent(name)}`;
const LONG_TIMEOUT = 120_000;

function filenameFrom(disposition: string | null, fallback: string): string {
  const match = disposition ? /filename="?([^";]+)"?/i.exec(disposition) : null;
  return match?.[1] ?? fallback;
}

async function download(name: string): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(`${backupPath(name)}/download`, { headers: authHeaders('GET') });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    if (res.status === 401) {
      throw new Error('本部署模式要求 API 凭据：请在 设置 → 高级 → 安全 录入服务端 MAHARNESS_API_TOKEN 的值');
    }
    throw Object.assign(new Error(body?.error ?? `下载失败（HTTP ${res.status}）`), { code: body?.code });
  }
  return { blob: await res.blob(), filename: filenameFrom(res.headers.get('content-disposition'), name) };
}

export const backupApi = {
  status: () => api<MaintenanceDbStatus>('/api/maintenance/db', { timeoutMs: 30_000 }),
  create: () =>
    api<MaintenanceBackupCreateResponse>('/api/maintenance/db/backup', {
      method: 'POST',
      body: '{}',
      timeoutMs: LONG_TIMEOUT,
    }),
  verify: (name: string) => api<MaintenanceBackupVerify>(`${backupPath(name)}/verify`, { method: 'POST', body: '{}' }),
  remove: (name: string) =>
    api<{ ok: boolean; name: string }>(backupPath(name), {
      method: 'DELETE',
      body: JSON.stringify({ confirm: true }),
    }),
  stageRestore: (name: string) =>
    api<MaintenanceRestoreStageResponse>('/api/maintenance/db/restore', {
      method: 'POST',
      body: JSON.stringify({ name, confirm: true }),
      timeoutMs: LONG_TIMEOUT,
    }),
  cancelRestore: () => api<MaintenanceRestoreCancelResponse>('/api/maintenance/db/restore/cancel', { method: 'POST', body: '{}' }),
  download,
};
