/**
 * 搜索结果质量评分、URL 规范化、近似去重与多样性重排。
 * 对标 SearXNG 结果去重合并、Perplexica 相关性重排与内容农场降权：
 * 全程纯本地确定性计算，不额外消耗 LLM Token。
 */

export interface SearchCandidate {
  title: string;
  url: string;
  snippet: string;
}

export interface RankedSearchResult extends SearchCandidate {
  domain: string;
  score: number;
}

const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid', 'spm', 'ref_src', 'ref_url']);

/** 高质量权威域名先验（启发式权重，非绝对可信度保证） */
const TRUSTED_DOMAIN_EXACT = new Set([
  'developer.mozilla.org',
  'docs.python.org',
  'nodejs.org',
  'github.com',
  'arxiv.org',
  'en.wikipedia.org',
  'zh.wikipedia.org',
  'stackoverflow.com',
  'learn.microsoft.com',
  'developer.android.com',
  'react.dev',
  'modelcontextprotocol.io',
]);

const CLICKBAIT_RE = /(震惊|不转不是|不看后悔|惊呆了|轰动全网|血赚|劲爆|shocking|you won't believe|what happens next)/i;

/** 规范化 URL 用于精确去重：去跟踪参数与 hash、保留路径大小写、排序剩余 query、去 www. 前缀 */
export function canonicalSearchUrl(raw: string): string {
  try {
    const url = new URL(raw.trim());
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    const kept = [...url.searchParams.entries()]
      .filter(([key]) => !key.toLowerCase().startsWith('utm_') && !TRACKING_PARAMS.has(key.toLowerCase()))
      .sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv));
    url.search = '';
    for (const [key, value] of kept) url.searchParams.append(key, value);
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString();
  } catch {
    return raw.trim();
  }
}

export function domainOf(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return 'unknown';
  }
}

function termsOf(text: string): string[] {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/[a-z0-9_]{2,}|[\u4e00-\u9fff]{2,}/g) ?? []) {
    out.add(w);
    if (/^[\u4e00-\u9fff]+$/.test(w) && w.length > 3) {
      for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2));
    }
  }
  return [...out];
}

function trigrams(text: string): Set<string> {
  const clean = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 2; i++) set.add(clean.slice(i, i + 3));
  if (clean.length >= 2 && clean.length < 3) set.add(clean.slice(0, 2));
  return set;
}

/** 字符 3-gram Jaccard 相似度（中英文皆适用，抗语序微调转载） */
export function trigramSimilarity(a: string, b: string): number {
  const sa = trigrams(a);
  const sb = trigrams(b);
  if (!sa.size || !sb.size) return 0;
  let inter = 0;
  for (const item of sa) if (sb.has(item)) inter++;
  return inter / (sa.size + sb.size - inter);
}

function authorityBonus(domain: string): number {
  if (TRUSTED_DOMAIN_EXACT.has(domain)) return 14;
  if (/(^|\.)(gov|edu)(\.[a-z]{2})?$/.test(domain)) return 12;
  if (/(docs\.|developer\.|learn\.)/.test(domain)) return 8;
  return 0;
}

/** 启发式质量分（0-100）：词项相关度 + 域名先验 + HTTPS + 摘要充实度 − 标题党惩罚 */
export function scoreSearchResult(query: string, item: SearchCandidate): number {
  const terms = termsOf(query);
  const title = item.title.toLowerCase();
  const snippet = item.snippet.toLowerCase();
  const url = item.url.toLowerCase();
  let hitTitle = 0;
  let hitSnippet = 0;
  let hitUrl = 0;
  for (const t of terms) {
    if (title.includes(t)) hitTitle++;
    if (snippet.includes(t)) hitSnippet++;
    if (url.includes(t)) hitUrl++;
  }
  const titleRatio = terms.length ? hitTitle / terms.length : 0;
  const snippetRatio = terms.length ? hitSnippet / terms.length : 0;
  let score = 20 + titleRatio * 26 + snippetRatio * 16 + Math.min(hitUrl, 4) * 1.5;
  score += authorityBonus(domainOf(item.url));
  if (url.startsWith('https://')) score += 4;
  if (item.snippet.length >= 60 && item.snippet.length <= 400) score += 7;
  else if (item.snippet.length < 20) score -= 8;
  if (CLICKBAIT_RE.test(item.title)) score -= 20;
  if (item.title.trim().length < 4) score -= 10;
  return Math.round(Math.max(0, Math.min(100, score)));
}

/** 精确 URL 去重（保留分数更高项）+ 近似文本去重（trigram ≥ 0.85 合并） */
export function dedupeQualityResults(query: string, raw: SearchCandidate[]): RankedSearchResult[] {
  const byUrl = new Map<string, RankedSearchResult>();
  for (const item of raw) {
    const key = canonicalSearchUrl(item.url);
    if (!key || !/^https?:\/\//i.test(item.url)) continue;
    const ranked: RankedSearchResult = { ...item, domain: domainOf(item.url), score: scoreSearchResult(query, item) };
    const prev = byUrl.get(key);
    if (!prev || ranked.score > prev.score) byUrl.set(key, ranked);
  }
  const sorted = [...byUrl.values()].sort((a, b) => b.score - a.score);
  const kept: RankedSearchResult[] = [];
  for (const item of sorted) {
    const dup = kept.some((k) => trigramSimilarity(`${k.title} ${k.snippet}`, `${item.title} ${item.snippet}`) >= 0.85);
    if (!dup) kept.push(item);
  }
  return kept;
}

/** MMR 多样性 + 同域名配额（默认单域最多 2 条，不足时再放宽） */
export function dedupeAndRankSearch(
  query: string,
  raw: SearchCandidate[],
  opts: { limit?: number; maxPerDomain?: number } = {},
): RankedSearchResult[] {
  const limit = Math.max(1, opts.limit ?? raw.length);
  const maxPerDomain = Math.max(1, opts.maxPerDomain ?? 2);
  const candidates = dedupeQualityResults(query, raw);
  const picked: RankedSearchResult[] = [];
  const remaining = [...candidates];
  const domainCount = new Map<string, number>();
  while (remaining.length && picked.length < limit) {
    let bestIdx = -1;
    let bestVal = -Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i]!;
      const used = domainCount.get(cand.domain) ?? 0;
      const overQuota = used >= maxPerDomain;
      // 主批次未满且仍在单域配额内优先；配额满时大幅降权但保留兜底机会
      const simPenalty = Math.max(0, ...picked.map((p) => trigramSimilarity(p.title + p.snippet, cand.title + cand.snippet)));
      const val = cand.score - simPenalty * 18 - (overQuota ? 45 : 0) - used * 4;
      if (val > bestVal) {
        bestVal = val;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    const [chosen] = remaining.splice(bestIdx, 1);
    if (!chosen) break;
    picked.push(chosen);
    domainCount.set(chosen.domain, (domainCount.get(chosen.domain) ?? 0) + 1);
  }
  return picked;
}
