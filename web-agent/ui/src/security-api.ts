// ui/src/security-api.ts —— 统一权限与审计中心 API 客户端（独立文件，避免 api.ts 继续膨胀）。
import { api, authHeaders } from './http';
import type { AuditPage, AuditQueryParams, SecretInventory, SecurityCenter, VaultEntryView } from './security-types';

function auditQuery(params: AuditQueryParams, format?: 'csv' | 'json'): string {
  const search = new URLSearchParams();
  for (const key of ['q', 'outcome', 'capability'] as const) {
    const value = params[key]?.trim();
    if (value) search.set(key, value);
  }
  for (const key of ['from', 'to', 'limit', 'offset'] as const) {
    const value = params[key];
    if (typeof value === 'number' && Number.isFinite(value)) search.set(key, String(value));
  }
  if (format) search.set('format', format);
  return search.toString();
}

function filenameFrom(disposition: string | null, format: 'csv' | 'json'): string {
  const match = disposition ? /filename="?([^";]+)"?/i.exec(disposition) : null;
  return match?.[1] ?? `maharness-audit.${format}`;
}

async function exportAudit(params: AuditQueryParams, format: 'csv' | 'json'): Promise<{ blob: Blob; filename: string }> {
  const query = auditQuery(params, format);
  const res = await fetch(`/api/security/audit?${query}`, { headers: authHeaders('GET') });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `导出失败（HTTP ${res.status}）`);
  }
  return { blob: await res.blob(), filename: filenameFrom(res.headers.get('content-disposition'), format) };
}

export const securityCenterApi = {
  get: () => api<SecurityCenter>('/api/security/center'),
  secrets: () => api<SecretInventory>('/api/security/secrets'),
  audit: (params: AuditQueryParams) => api<AuditPage>(`/api/security/audit?${auditQuery(params)}`),
  exportAudit,
  rotateVault: (ref: string, value: string) =>
    api<{ ok: boolean; entry: VaultEntryView }>(`/api/security/secrets/vault/${encodeURIComponent(ref)}/rotate`, {
      method: 'POST',
      body: JSON.stringify({ value }),
    }),
  revokeVault: (ref: string) => api<{ ok: boolean }>(`/api/security/secrets/vault/${encodeURIComponent(ref)}`, { method: 'DELETE' }),
};
