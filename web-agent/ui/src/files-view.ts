export interface TreeEntry {
  name: string;
  type: 'dir' | 'file';
  size: number;
}

type FileKind = 'markdown' | 'code' | 'data' | 'document' | 'image' | 'archive' | 'text' | 'other';

const CODE_EXT = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'json',
  'yaml',
  'yml',
  'toml',
  'sh',
  'bash',
  'css',
  'scss',
  'html',
  'xml',
  'sql',
  'go',
  'rs',
  'java',
  'c',
  'h',
  'cpp',
  'hpp',
]);
const DATA_EXT = new Set(['csv', 'tsv', 'xlsx', 'xls']);
const DOCUMENT_EXT = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx', 'bib']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);
const ARCHIVE_EXT = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar']);
const TEXT_EXT = new Set(['txt', 'rst', 'log', 'ini', 'conf', 'env']);

function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

export function fileKind(path: string): FileKind {
  const ext = extensionOf(path);
  if (ext === 'md' || ext === 'mdx') return 'markdown';
  if (CODE_EXT.has(ext)) return 'code';
  if (DATA_EXT.has(ext)) return 'data';
  if (DOCUMENT_EXT.has(ext)) return 'document';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (ARCHIVE_EXT.has(ext)) return 'archive';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'other';
}

export function fileTypeLabel(path: string): string {
  return extensionOf(path).toUpperCase() || 'FILE';
}

export function formatFileSize(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B';
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) {
    const kb = size / 1024;
    return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  }
  const mb = size / (1024 * 1024);
  return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
}

export function fileStats(text: string): { lines: number; chars: number } {
  return {
    lines: text.length === 0 ? 0 : text.split('\n').length,
    chars: Array.from(text).length,
  };
}

export function pathSegments(path: string): string[] {
  return path.split(/[\\/]/).filter(Boolean);
}

export function splitMatch(text: string, query: string): { text: string; match: boolean }[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [{ text, match: false }];
  const lower = text.toLowerCase();
  const parts: { text: string; match: boolean }[] = [];
  let start = 0;
  let index = lower.indexOf(needle);
  while (index !== -1) {
    if (index > start) parts.push({ text: text.slice(start, index), match: false });
    parts.push({ text: text.slice(index, index + needle.length), match: true });
    start = index + needle.length;
    index = lower.indexOf(needle, start);
  }
  if (start < text.length) parts.push({ text: text.slice(start), match: false });
  return parts.length > 0 ? parts : [{ text, match: false }];
}

export function sortTreeEntries<T extends { name: string; type: 'dir' | 'file' }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
  });
}

export function gitChangeLabel(status: string): string {
  const labels: Record<string, string> = {
    M: '修改',
    A: '新增',
    D: '删除',
    R: '重命名',
    C: '复制',
    '??': '未跟踪',
    U: '未跟踪',
  };
  return labels[status] ?? (status || '变更');
}

export function gitChangeTone(status: string): 'attention' | 'success' | 'danger' | 'muted' {
  if (status === 'D') return 'danger';
  if (status === 'M') return 'attention';
  if (status === 'A') return 'success';
  return 'muted';
}

export function isMaterialPath(path: string): boolean {
  return /\.(pdf|docx|xlsx|csv|pptx|bib)$/i.test(path);
}
