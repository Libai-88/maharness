import { api, authHeaders } from './api';
export interface MaterialRef {
  id: string;
  version: string;
}
export interface Material extends MaterialRef {
  name: string;
  path: string;
  format: string;
  size: number;
  workspace: string;
  createdAt: number;
}

export interface XlsxRecalcSummary {
  formulaCount: number;
  updated: number;
  errorCount: number;
  unsupportedCount: number;
  circularCount: number;
  durationMs: number;
}
export interface DocumentLink {
  text: string;
  href: string;
}
export interface DocumentNote {
  kind: 'footnote' | 'endnote';
  id: string;
  text: string;
}
export interface DocumentComment {
  id: string;
  author?: string;
  date?: string;
  text: string;
  parentId?: string;
  blockId?: string;
}
export interface DocumentBlock {
  id: string;
  type: string;
  text: string;
  anchor: { version: string; blockId: string; page?: number; sheet?: string; cell?: string; slide?: number };
  rows?: string[][];
  image?: string;
  formula?: string;
  headingLevel?: number;
  links?: DocumentLink[];
  notes?: DocumentNote[];
  comments?: DocumentComment[];
  speakerNotes?: boolean;
}
export interface DocumentContent {
  version: string;
  format: string;
  blocks: DocumentBlock[];
  total: number;
  nextOffset?: number;
  warnings: string[];
  editable: boolean;
  annotations?: DocumentComment[];
}
export interface PdfPagesRequest {
  operation: 'merge' | 'reorder' | 'extract' | 'delete' | 'rotate' | 'watermark';
  sourceIds?: string[];
  pages?: string;
  order?: number[];
  degrees?: number;
  rotations?: { page: number; degrees: number }[];
  watermarkText?: string;
  pageNumbers?: boolean;
  version?: string;
}
export interface OcrRuntimeInfo {
  state: 'stopped' | 'idle' | 'busy';
  running: boolean;
  pid: number | null;
  modelDir: string | null;
  rssBytes: number;
  rssMb: number;
  activeJobs: number;
  jobsCompleted: number;
  idleMs: number | null;
  idleRemainingMs: number | null;
  startedAt: number | null;
}

export interface MaterialCapabilities {
  document: boolean;
  search: boolean;
  maxBytes: number;
  maxAttachments: number;
  ocr: {
    image: boolean;
    pdf: boolean;
    status: string;
    engine?: string;
    builtin?: { installed: boolean; modelDir: string | null };
    runtime?: OcrRuntimeInfo | null;
    config: {
      command?: string;
      args?: string[];
      pdfCommand?: string;
      pdfArgs?: string[];
      engine?: 'auto' | 'builtin' | 'external';
      modelDir?: string;
      idleMs?: number;
    };
  };
}
async function checked(response: Response) {
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error ?? `文件请求失败（${response.status}）`);
  }
  return response;
}
export const materialApi = {
  capabilities: () => api<MaterialCapabilities>('/api/materials/capabilities'),
  configureOcr: (config: Partial<MaterialCapabilities['ocr']['config']>) =>
    api('/api/document/ocr', { method: 'PUT', body: JSON.stringify(config) }),
  stopOcrProcess: () => api<{ ok: boolean; runtime: OcrRuntimeInfo }>('/api/document/ocr/process/stop', { method: 'POST', body: '{}' }),
  uninstallOcrModels: () =>
    api<{ ok: boolean; status: { installed: boolean; modelDir: string } }>('/api/document/ocr/models/uninstall', {
      method: 'POST',
      body: '{}',
    }),
  installOcrModels: (sourceDir?: string) =>
    api<{ ok: boolean; status: { installed: boolean; modelDir: string } }>('/api/document/ocr/models/install', {
      method: 'POST',
      body: JSON.stringify(sourceDir ? { sourceDir } : {}),
      timeoutMs: 180_000,
    }),
  register: (path: string, session?: string, workspaceId?: string) =>
    api<Material>(
      `/api/materials/register${session ? `?session=${encodeURIComponent(session)}` : workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`,
      { method: 'POST', body: JSON.stringify({ path }) },
    ),
  artifact: (runId: string, artifactId: string) =>
    api<Material>('/api/materials/artifact', { method: 'POST', body: JSON.stringify({ runId, artifactId }) }),
  get: (id: string) => api<Material>(`/api/materials/${encodeURIComponent(id)}`),
  async upload(file: File, session?: string, workspaceId?: string) {
    if (file.size > 20 * 1024 * 1024) throw new Error('单文件不能超过 20 MB');
    const response = await checked(
      await fetch(
        `/api/materials/import?name=${encodeURIComponent(file.name)}${session ? `&session=${encodeURIComponent(session)}` : workspaceId ? `&workspaceId=${encodeURIComponent(workspaceId)}` : ''}`,
        {
          method: 'POST',
          headers: { ...authHeaders('POST'), 'Content-Type': 'application/octet-stream' },
          body: file,
        },
      ),
    );
    return response.json() as Promise<Material>;
  },
  /**
   * 带真实字节进度的附件上传：XHR 的 upload.progress 驱动粒子上传瓦片，AbortSignal 取消请求。
   * 普通上传仍走 fetch；这里只给需要进度/取消的交互式附件托盘使用。
   */
  uploadWithProgress(
    file: File,
    session: string | undefined,
    onProgress: (progress: number) => void,
    signal?: AbortSignal,
  ): Promise<Material> {
    if (file.size > 20 * 1024 * 1024) return Promise.reject(new Error('单文件不能超过 20 MB'));
    return new Promise<Material>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('上传已取消', 'AbortError'));
        return;
      }
      const xhr = new XMLHttpRequest();
      const url = `/api/materials/import?name=${encodeURIComponent(file.name)}${session ? `&session=${encodeURIComponent(session)}` : ''}`;
      const failFromResponse = () => {
        let message = `文件请求失败（${xhr.status}）`;
        try {
          const data = JSON.parse(xhr.responseText || '{}') as { error?: string };
          if (data.error) message = data.error;
        } catch {
          // 非 JSON 错误页保留状态码兜底提示
        }
        reject(new Error(message));
      };
      const onAbort = () => {
        xhr.abort();
        reject(new DOMException('上传已取消', 'AbortError'));
      };
      xhr.open('POST', url);
      for (const [key, value] of Object.entries(authHeaders('POST'))) xhr.setRequestHeader(key, value);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(Math.min(1, event.loaded / event.total));
      };
      xhr.onload = () => {
        signal?.removeEventListener('abort', onAbort);
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            onProgress(1);
            resolve(JSON.parse(xhr.responseText) as Material);
          } catch {
            reject(new Error('文件请求响应解析失败'));
          }
          return;
        }
        failFromResponse();
      };
      xhr.onerror = () => {
        signal?.removeEventListener('abort', onAbort);
        reject(new Error('文件请求失败'));
      };
      xhr.onabort = () => {
        signal?.removeEventListener('abort', onAbort);
        reject(new DOMException('上传已取消', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      xhr.send(file);
    });
  },
  preview: (material: MaterialRef, offset = 0, block?: string) =>
    api<DocumentContent>(
      `/api/materials/${encodeURIComponent(material.id)}/preview?version=${encodeURIComponent(material.version)}&offset=${offset}${block ? `&block=${encodeURIComponent(block)}` : ''}`,
    ),
  editPdfPages: (materialId: string, body: PdfPagesRequest) =>
    api<{ material: Material; pageCount: number }>(`/api/materials/${encodeURIComponent(materialId)}/pdf-pages`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  recalcXlsx: (materialId: string, version?: string) =>
    api<{ material: Material; report: XlsxRecalcSummary }>(`/api/materials/${encodeURIComponent(materialId)}/xlsx-recalc`, {
      method: 'POST',
      body: JSON.stringify(version ? { version } : {}),
    }),
  async blob(material: MaterialRef) {
    return (
      await checked(
        await fetch(`/api/materials/${encodeURIComponent(material.id)}/content?version=${encodeURIComponent(material.version)}`, {
          headers: authHeaders(),
        }),
      )
    ).blob();
  },
  async download(material: Material) {
    const blob = await materialApi.blob(material);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = material.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
