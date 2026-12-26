// ui/src/session-branch-api.ts —— 会话分叉与导出（独立小模块，避免继续膨胀 api.ts）。
import type { SessionForkResponse } from './generated/contracts';
import { api, authHeaders } from './http';

export type SessionExportFormat = 'markdown' | 'json';

function exportFilename(id: string, format: SessionExportFormat, header: string | null): string {
  const matched = header?.match(/filename="([^"]+)"/);
  if (matched?.[1]) return matched[1];
  const safe = id.replace(/[^A-Za-z0-9_-]/g, '_');
  return `session-${safe}.${format === 'json' ? 'json' : 'md'}`;
}

async function exportErrorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `导出失败（HTTP ${res.status}）`;
}

export const sessionBranchApi = {
  fork: (id: string, body: { messageId?: string; title?: string } = {}) =>
    api<SessionForkResponse>(`/api/sessions/${encodeURIComponent(id)}/fork`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  download: async (id: string, format: SessionExportFormat = 'markdown'): Promise<void> => {
    const url = `/api/sessions/${encodeURIComponent(id)}/export?format=${format}`;
    const res = await fetch(url, { headers: authHeaders('GET') });
    if (!res.ok) throw new Error(await exportErrorMessage(res));
    const blob = await res.blob();
    const filename = exportFilename(id, format, res.headers.get('content-disposition'));
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 0);
  },
};
