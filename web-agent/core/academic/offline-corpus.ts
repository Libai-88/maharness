/** 学术检索离线核验：来源去重、来源域名归并、离线样本覆盖检查（不访问网络）。 */
import { normalizeDoi, type Reference } from './citation';

export interface DuplicateGroup {
  key: string;
  kept: Reference;
  duplicates: Reference[];
}

export interface DedupeResult {
  unique: Reference[];
  duplicateCount: number;
  groups: DuplicateGroup[];
}

export interface OfflineCorpusReport extends DedupeResult {
  sources: Record<string, number>;
  expectedDois: string[];
  missingDois: string[];
  ok: boolean;
}

function normalizeTitle(title?: string): string {
  return (title ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normalizeUrl(url?: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    for (const key of [...parsed.searchParams.keys()]) if (/^utm_/i.test(key)) parsed.searchParams.delete(key);
    return `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

function safeDoi(input?: string): string {
  if (!input?.trim()) return '';
  try {
    return normalizeDoi(input);
  } catch {
    return '';
  }
}

/** 去重键优先级：DOI → URL → 标题+年份；同类键冲突时归并到先出现的记录。 */
export function referenceKey(ref: Reference): string {
  const doi = safeDoi(ref.doi);
  if (doi) return `doi:${doi}`;
  const url = normalizeUrl(ref.url);
  if (url) return `url:${url}`;
  const title = normalizeTitle(ref.title);
  return title ? `title:${title}:${ref.year ?? ''}` : `raw:${ref.source}:${ref.retrievedAt}`;
}

export function dedupeReferences(refs: Reference[]): DedupeResult {
  const byKey = new Map<string, DuplicateGroup>();
  const byTitle = new Map<string, DuplicateGroup>();
  const groups: DuplicateGroup[] = [];
  for (const ref of refs) {
    const key = referenceKey(ref);
    const title = normalizeTitle(ref.title);
    const titleKey = title && ref.year ? `${title}:${ref.year}` : '';
    const existing = byKey.get(key) ?? (titleKey ? byTitle.get(titleKey) : undefined);
    if (existing) {
      existing.duplicates.push(ref);
      continue;
    }
    const group: DuplicateGroup = { key, kept: ref, duplicates: [] };
    byKey.set(key, group);
    if (titleKey && !byTitle.has(titleKey)) byTitle.set(titleKey, group);
    groups.push(group);
  }
  const duplicates = groups.filter((group) => group.duplicates.length > 0);
  return {
    unique: groups.map((group) => group.kept),
    duplicateCount: duplicates.reduce((sum, group) => sum + group.duplicates.length, 0),
    groups: duplicates,
  };
}

function hostOf(ref: Reference): string {
  for (const candidate of [ref.source, ref.url]) {
    if (!candidate) continue;
    try {
      return new URL(candidate).hostname.toLowerCase();
    } catch {
      // 继续尝试下一个来源字段
    }
  }
  return 'offline';
}

/** 对离线检索结果做去重、来源分布与期望 DOI 覆盖核验。 */
export function verifyOfflineCorpus(refs: Reference[], expectedDois: string[] = []): OfflineCorpusReport {
  const deduped = dedupeReferences(refs);
  const sources: Record<string, number> = {};
  for (const ref of deduped.unique) {
    const host = hostOf(ref);
    sources[host] = (sources[host] ?? 0) + 1;
  }
  const present = new Set(deduped.unique.map((ref) => safeDoi(ref.doi)).filter(Boolean));
  const expected = expectedDois.map((doi) => safeDoi(doi)).filter(Boolean);
  const missingDois = expected.filter((doi) => !present.has(doi));
  return { ...deduped, sources, expectedDois: expected, missingDois, ok: missingDois.length === 0 && deduped.unique.length > 0 };
}

/** 固定离线样本：含 DOI 大小写重复、标题重复与一条独立记录，可复现测试。 */
export const OFFLINE_SAMPLE_REFERENCES: Reference[] = [
  {
    doi: '10.1000/ABC.1',
    title: 'Local Agent Harness Evaluation',
    authors: ['A. Researcher'],
    year: 2025,
    source: 'https://api.crossref.org/works',
    retrievedAt: '2026-01-01T00:00:00.000Z',
    verification: 'metadata_retrieved',
    url: 'https://doi.org/10.1000/abc.1',
  },
  {
    doi: '10.1000/abc.1',
    title: 'Local Agent Harness Evaluation (duplicate)',
    source: 'https://api.crossref.org/works',
    retrievedAt: '2026-01-02T00:00:00.000Z',
    verification: 'metadata_retrieved',
  },
  {
    doi: '10.1000/def.2',
    title: 'Agent OS Notes',
    source: 'https://api.openalex.org/works',
    retrievedAt: '2026-01-03T00:00:00.000Z',
    verification: 'metadata_retrieved',
  },
  {
    doi: '10.1000/XYZ.9',
    title: 'Agent OS Notes',
    year: 2025,
    source: 'https://api.openalex.org/works',
    retrievedAt: '2026-01-04T00:00:00.000Z',
    verification: 'metadata_retrieved',
    url: 'https://api.openalex.org/works/W2',
  },
];
