/**
 * search 插件四个工具的执行内核（web_search / web_fetch / web_crawl / research_verify）：
 * 工具声明与注册在 register.ts，本文件只保留可单测的执行逻辑、站点礼貌限速、缓存策略与多源核验。
 */
import type { ToolContext } from '../../kernel/plugin-api';
import { canonicalSearchUrl, dedupeAndRankSearch, type SearchCandidate } from './quality';
import { sharedSiteRateLimiter, type SiteRateLimiter } from './rate-limit';
import { verifyClaim } from './verify';

export interface FetchedDocument {
  finalUrl: string;
  contentType: string;
  body: string;
  bytes: number;
  redirected: number;
}

export interface SearchToolDeps {
  runSearch: (query: string, max: number) => Promise<SearchCandidate[]>;
  searchProvider: () => string;
  fetchDoc: (url: string, signal?: AbortSignal) => Promise<FetchedDocument>;
  htmlToText: (html: string, mode: 'text' | 'markdown') => string;
  extractTitle: (html: string) => string | undefined;
  limiter?: SiteRateLimiter;
  defaultTtlMs?: number;
}

type CacheMode = 'default' | 'refresh' | 'only';

function cacheOptions(args: { cache_mode?: string; cache_ttl?: number }, defaultTtlMs: number): { mode: CacheMode; ttlMs: number } {
  const mode: CacheMode = args.cache_mode === 'refresh' || args.cache_mode === 'only' ? args.cache_mode : 'default';
  const ttlSec = Math.min(86_400, Math.max(0, Number(args.cache_ttl ?? 0) || Math.round(defaultTtlMs / 1000)));
  return { mode, ttlMs: Math.max(1000, ttlSec * 1000) };
}

function cacheHitTrace(tctx: ToolContext, key: string, label: string, meta?: { ttlRemainingMs: number; hits: number }): void {
  tctx.trace
    .startStep({ traceId: tctx.traceId ?? '', turn: tctx.turn, type: 'cache_hit', name: 'L2', cacheLayer: 'L2', cacheKey: key })
    .finish({
      outputSummary: meta
        ? `${label} 缓存命中（剩余 ${Math.ceil(meta.ttlRemainingMs / 60_000)} 分钟，第 ${meta.hits} 次）`
        : `${label} 缓存命中`,
    });
}

function htmlBodyText(doc: FetchedDocument, mode: 'text' | 'markdown' | 'html', htmlToText: SearchToolDeps['htmlToText']): string {
  const isHtml = doc.contentType.includes('html') || (mode !== 'html' && /^\s*</.test(doc.body));
  return mode === 'html' ? doc.body : isHtml ? htmlToText(doc.body, mode as 'text' | 'markdown') : doc.body;
}

export type WebSearchArgs = { query?: string; max_results?: number; max_per_domain?: number; cache_mode?: string; cache_ttl?: number };

function searchProviderLabel(source: string): string {
  if (source === 'searxng') return 'SearXNG';
  if (source === 'tavily') return 'Tavily';
  return 'DuckDuckGo';
}

export async function runWebSearch(args: WebSearchArgs, tctx: ToolContext, deps: SearchToolDeps) {
  const query = String(args.query ?? '').trim();
  if (!query) return { ok: false, error: '缺少 query 参数' };
  const max = Math.min(Math.max(Math.trunc(Number(args.max_results) || 5), 1), 10);
  const maxPerDomain = Math.min(5, Math.max(1, Math.trunc(Number(args.max_per_domain) || 2)));
  const source = deps.searchProvider();
  const { mode, ttlMs } = cacheOptions(args, deps.defaultTtlMs ?? 600_000);
  const key = tctx.cache.makeKey(['web_search', 'v3', query.toLowerCase(), String(max), String(maxPerDomain)], {
    tenantId: tctx.tenantId,
  });
  if (mode !== 'refresh') {
    const hit = tctx.cache.l2Get(key);
    if (hit.hit) {
      cacheHitTrace(tctx, key, 'web_search', hit.meta);
      return { ok: true, data: { ...(hit.value as object), cacheHit: true } };
    }
  }
  if (mode === 'only') {
    return { ok: true, data: { query, source, count: 0, results: [], cacheOnly: true, cacheHit: false } };
  }
  try {
    const rawResults = await deps.runSearch(query, Math.max(max, 10));
    const results = dedupeAndRankSearch(query, rawResults, { limit: max, maxPerDomain });
    const data = { query, source, count: results.length, results };
    tctx.cache.l2Set(key, data, ttlMs, tctx.tenantId);
    return { ok: true, data: { ...data, cacheHit: false } };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `${searchProviderLabel(source)} 搜索失败（${reason}）。可稍后重试；可配置 SEARXNG_BASE_URL / TAVILY_API_KEY 或 SEARCH_PROXY。`,
    };
  }
}

export type WebFetchArgs = { url?: string; format?: string; maxChars?: number; cache_mode?: string; cache_ttl?: number };

function fetchFormat(format: string | undefined): 'text' | 'markdown' | 'html' {
  if (format === 'markdown') return 'markdown';
  return format === 'html' ? 'html' : 'text';
}

function fetchedTitle(doc: FetchedDocument, text: string, mode: 'text' | 'markdown' | 'html', deps: SearchToolDeps): string | undefined {
  if (mode === 'html') return undefined;
  return text !== doc.body || doc.contentType.includes('html') ? deps.extractTitle(doc.body) : undefined;
}

export async function runWebFetch(args: WebFetchArgs, tctx: ToolContext, deps: SearchToolDeps) {
  const raw = String(args.url ?? '').trim();
  if (!raw) return { ok: false, error: '缺少 url 参数' };
  const mode = fetchFormat(args.format);
  const maxChars = Math.min(40_000, Math.max(500, Math.floor(Number(args.maxChars) || 8000)));
  const { mode: cacheMode, ttlMs } = cacheOptions(args, deps.defaultTtlMs ?? 600_000);
  const key = tctx.cache.makeKey(['web_fetch', 'v2', canonicalSearchUrl(raw), mode, String(maxChars)], { tenantId: tctx.tenantId });
  if (cacheMode !== 'refresh') {
    const hit = tctx.cache.l2Get(key);
    if (hit.hit) {
      cacheHitTrace(tctx, key, 'web_fetch', hit.meta);
      return { ok: true, data: hit.value };
    }
  }
  if (cacheMode === 'only') return { ok: false, error: 'cache_mode=only 未命中本地缓存，未发起网络请求' };
  const limiter = deps.limiter ?? sharedSiteRateLimiter;
  try {
    const doc = await limiter.run(raw, () => deps.fetchDoc(raw, tctx.signal), tctx.signal);
    const text = htmlBodyText(doc, mode, deps.htmlToText);
    const title = fetchedTitle(doc, text, mode, deps);
    const data = {
      url: raw,
      finalUrl: doc.finalUrl,
      contentType: doc.contentType,
      title,
      text: text.slice(0, maxChars),
      totalChars: text.length,
      truncated: text.length > maxChars,
      redirected: doc.redirected || undefined,
    };
    tctx.cache.l2Set(key, data, ttlMs, tctx.tenantId);
    return { ok: true, data, evidence: [{ kind: 'url' as const, label: title || doc.finalUrl, ref: doc.finalUrl }] };
  } catch (err) {
    return { ok: false, error: `抓取失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

interface CrawlPage {
  url: string;
  finalUrl?: string;
  title?: string;
  text?: string;
  totalChars?: number;
  truncated?: boolean;
  error?: string;
}

async function crawlOnePage(
  raw: string,
  opts: { mode: 'text' | 'markdown'; perPage: number; cacheMode: CacheMode; ttlMs: number },
  tctx: ToolContext,
  deps: SearchToolDeps,
  limiter: SiteRateLimiter,
): Promise<CrawlPage> {
  const { mode, perPage, cacheMode, ttlMs } = opts;
  const key = tctx.cache.makeKey(['web_crawl', 'v2', canonicalSearchUrl(raw), mode, String(perPage)], { tenantId: tctx.tenantId });
  const hit = cacheMode !== 'refresh' ? tctx.cache.l2Get(key) : { hit: false as const };
  if (hit.hit) return hit.value as CrawlPage;
  if (cacheMode === 'only') return { url: raw, error: 'cache_mode=only 未命中本地缓存' };
  try {
    const doc = await limiter.run(raw, () => deps.fetchDoc(raw, tctx.signal), tctx.signal);
    const isHtml = doc.contentType.includes('html') || /^\s*</.test(doc.body);
    const text = isHtml ? deps.htmlToText(doc.body, mode) : doc.body;
    const page: CrawlPage = {
      url: raw,
      finalUrl: doc.finalUrl,
      title: isHtml ? deps.extractTitle(doc.body) : undefined,
      text: text.slice(0, perPage),
      totalChars: text.length,
      truncated: text.length > perPage,
    };
    tctx.cache.l2Set(key, page, ttlMs, tctx.tenantId);
    return page;
  } catch (err) {
    return { url: raw, error: err instanceof Error ? err.message : String(err) };
  }
}

export type WebCrawlArgs = { urls?: string[]; maxChars?: number; format?: string; cache_mode?: string; cache_ttl?: number };

export async function runWebCrawl(args: WebCrawlArgs, tctx: ToolContext, deps: SearchToolDeps) {
  const limiter = deps.limiter ?? sharedSiteRateLimiter;
  const urls = [...new Set((Array.isArray(args.urls) ? args.urls : []).map((url) => String(url).trim()).filter(Boolean))];
  if (!urls.length) return { ok: false, error: '缺少 urls' };
  if (urls.length > 5) return { ok: false, error: `最多抓取 5 个 URL（收到 ${urls.length}）` };
  const mode = args.format === 'text' ? 'text' : 'markdown';
  const requested = Math.min(12_000, Math.max(500, Math.floor(Number(args.maxChars) || 6_000)));
  const perPage = Math.min(requested, Math.floor(32_000 / urls.length));
  const { mode: cacheMode, ttlMs } = cacheOptions(args, deps.defaultTtlMs ?? 600_000);
  const pages: CrawlPage[] = new Array(urls.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < urls.length && urls[index] !== undefined; index = next++) {
      pages[index] = await crawlOnePage(urls[index]!, { mode, perPage, cacheMode, ttlMs }, tctx, deps, limiter);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, urls.length) }, () => worker()));
  const completed = pages.filter((page) => !page.error);
  if (!completed.length) return { ok: false, error: `全部页面抓取失败：${pages.map((page) => `${page.url}: ${page.error}`).join('；')}` };
  return {
    ok: true,
    data: {
      count: completed.length,
      failed: pages.length - completed.length,
      totalChars: completed.reduce((sum, page) => sum + (page.totalChars ?? 0), 0),
      pages,
      citations: completed.map((page, index) => ({ index: index + 1, title: page.title, url: page.finalUrl ?? page.url })),
    },
  };
}

export type ResearchVerifyArgs = { claim?: string; maxSources?: number };

export async function runResearchVerify(args: ResearchVerifyArgs, tctx: ToolContext, deps: SearchToolDeps) {
  const claim = String(args.claim ?? '').trim();
  if (claim.length < 4) return { ok: false, error: 'claim 过短，请给出明确的事实命题' };
  const limiter = deps.limiter ?? sharedSiteRateLimiter;
  const fetchText = async (url: string, signal?: AbortSignal) => {
    const doc = await limiter.run(url, () => deps.fetchDoc(url, signal), signal);
    return doc.contentType.includes('html') || /^\s*</.test(doc.body) ? deps.htmlToText(doc.body, 'text') : doc.body;
  };
  const result = await verifyClaim(
    { claim, maxSources: args.maxSources },
    { signal: tctx.signal, search: (q, max) => deps.runSearch(q, max), fetchText },
  );
  const summaryLine = result.sources.map((s, i) => `[${i + 1}] ${s.domain} (${s.stance}): ${s.evidence[0] ?? '无相关句子'}`).join('\n');
  const header = `核验结论：${result.verdict}（一致性 ${result.consensusScore}/100，独立域名 ${result.independentDomains}，支持 ${result.supportCount}/反驳 ${result.refuteCount}）`;
  return {
    ok: true,
    data: { ...result, summary: `${header}\n${summaryLine}` },
    evidence: result.sources.map((s) => ({ kind: 'url' as const, label: `${s.domain}（${s.stance}）`, ref: s.url })),
  };
}
