// ui/src/session-branch-api.ts —— 会话分叉与导出（独立小模块，避免继续膨胀 api.ts）。
import type { Session, SessionForkRequest, SessionForkResponse, SessionLineageResponse } from './generated/contracts';
import { api, authHeaders } from './http';

export type SessionExportFormat = 'markdown' | 'json' | 'zip';

function exportFilename(id: string, format: SessionExportFormat, header: string | null): string {
  const matched = header?.match(/filename="([^"]+)"/);
  if (matched?.[1]) return matched[1];
  const safe = id.replace(/[^A-Za-z0-9_-]/g, '_');
  const ext = format === 'zip' ? 'zip' : format === 'json' ? 'json' : 'md';
  return `session-${safe}.${ext}`;
}

async function exportErrorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `导出失败（HTTP ${res.status}）`;
}

export const sessionBranchApi = {
  fork: (id: string, body: SessionForkRequest = {}) =>
    api<SessionForkResponse>(`/api/sessions/${encodeURIComponent(id)}/fork`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  lineage: (id: string) => api<SessionLineageResponse>(`/api/sessions/${encodeURIComponent(id)}/lineage`),
  getSession: (id: string) => api<Session>(`/api/sessions/${encodeURIComponent(id)}`),
  listMessages: (id: string) =>
    api<
      | { messages?: Array<{ id: string; role: string; content: string; images?: string[] }> }
      | Array<{ id: string; role: string; content: string; images?: string[] }>
    >(`/api/sessions/${encodeURIComponent(id)}/messages?limit=500`),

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
    // Chromium 在 Linux headless runner 上会异步读取 Blob 才开始落盘；0ms 立即回收会让下载被取消。
    // 全量回归并发高时浏览器接管 Blob 可能超过 1s（Nightly 曾出现等待 download 事件 45s 超时），
    // 保留 60s 后回收，单个 Blob URL 内存开销可忽略，避免导出事件偶发丢失。
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  },
};
