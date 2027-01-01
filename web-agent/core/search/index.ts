/**
 * 搜索 provider 优先级：SEARXNG_BASE_URL → TAVILY_API_KEY → DuckDuckGo（零配置兜底）。
 */
import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import type { Plugin } from '../../kernel/plugin-api';
import { isPrivateAddress, stripBrackets } from '../../kernel/core-sdk/content';
import { loadUndici, undiciFetch, type UndiciResponse } from './undici-lazy';

const SEARCH_TTL = 10 * 60_000;

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function searchTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const word of query.toLowerCase().match(/[a-z0-9_]{2,}|[\u4e00-\u9fff]{2,}/g) ?? []) {
    terms.add(word);
    if (/^[\u4e00-\u9fff]+$/.test(word)) {
      for (let index = 0; index < word.length - 1; index++) terms.add(word.slice(index, index + 2));
    }
  }
  return [...terms];
}

function canonicalResultUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = '';
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString().toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function dedupeSearchResults(results: SearchResult[]): SearchResult[] {
  const seen = new Set<string>();
  return results.filter((result) => {
    const key = canonicalResultUrl(result.url);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 轻量本地重排：标题命中权重高于摘要和 URL，不依赖额外模型/网络。 */
export function rerankSearchResults(query: string, results: SearchResult[]): SearchResult[] {
  const terms = searchTerms(query);
  if (!terms.length) return results;
  const scoreOf = (result: SearchResult): number => {
    const title = result.title.toLowerCase();
    const snippet = result.snippet.toLowerCase();
    const url = result.url.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (title.includes(term)) score += 6;
      if (snippet.includes(term)) score += 2;
      if (url.includes(term)) score += 1;
    }
    return score;
  };
  return results
    .map((result, index) => ({ result, index, score: scoreOf(result) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ result }) => result);
}

/** 可选代理：固定搜索服务请求走 HTTP 代理（如 http://127.0.0.1:7897），直连受限时使用
 *  注意：必须用 undici 自带的 fetch + ProxyAgent（Node 全局 fetch 与其内嵌旧版 undici 不兼容）
 *  v3.1 惰性化：不再做模块顶层常量——SEARCH_PROXY 变更后（.env 热更新）无需 reload 也取新值；
 *  按 proxy 值缓存实例（同值复用，避免每次创建）。 */
const dispatchers = new Map<string, import('undici').Dispatcher>();
let activeProxy: string | undefined;

/** SEARCH_PROXY 是部署信任边界：只接受明确的 HTTP(S) 代理端点，不允许
 * 把凭据、查询参数或片段混入连接配置，避免日志/错误链路意外携带秘密。 */
export function validateSearchProxy(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('SEARCH_PROXY 必须是合法的 http/https URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('SEARCH_PROXY 仅支持 http/https 代理');
  }
  if (!url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error('SEARCH_PROXY 不得包含凭据、查询参数或片段');
  }
  return url;
}

export function getSearchDispatcher(): import('undici').Dispatcher | undefined {
  const proxy = process.env.SEARCH_PROXY;
  if (!proxy) {
    for (const dispatcher of dispatchers.values()) void dispatcher.close().catch(() => undefined);
    dispatchers.clear();
    activeProxy = undefined;
    return undefined;
  }
  validateSearchProxy(proxy);
  if (activeProxy !== proxy) {
    for (const [key, dispatcher] of dispatchers) {
      if (key !== proxy) {
        void dispatcher.close().catch(() => undefined);
        dispatchers.delete(key);
      }
    }
    activeProxy = proxy;
  }
  let d = dispatchers.get(proxy);
  if (!d) {
    d = new (loadUndici().ProxyAgent)(proxy);
    dispatchers.set(proxy, d);
  }
  return d;
}

// ---------- 网页抓取（web_fetch）：SSRF 防护 + HTML→文本/Markdown ----------

const FETCH_MAX_BYTES = 5_000_000;

/** 去标签但保留内部空白（pre/代码块用）；实体解码交给 decodeHtml */
function stripMarkup(s: string): string {
  return s.replace(/<[^>]*>/g, '');
}

/** HTML → 纯文本或轻量 Markdown（保留标题/链接/列表/换行结构） */
function htmlToText(html: string, mode: 'text' | 'markdown'): string {
  let s = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(svg|canvas|noscript)[\s\S]*?<\/\1>/gi, ' ');
  if (mode === 'markdown') {
    s = s
      .replace(
        /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi,
        (_, n: string, t: string) => `\n\n${'#'.repeat(Number(n))} ${decodeHtml(stripMarkup(t)).trim()}\n`,
      )
      .replace(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, h: string, t: string) => `[${decodeHtml(stripMarkup(t)).trim()}](${h})`)
      .replace(
        /<li[^>]*>([\s\S]*?)<\/li>/gi,
        (_, t: string) =>
          `- ${decodeHtml(stripMarkup(t))
            .trim()
            .replace(/\s*\n\s*/g, ' ')}\n`,
      )
      .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, t: string) => `\n\`\`\`\n${decodeHtml(stripMarkup(t)).replace(/\s+$/g, '')}\n\`\`\`\n`)
      .replace(/<\/(p|div|tr|section|article|header|footer)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n');
  }
  s = decodeHtml(stripMarkup(s));
  return s
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractTitle(html: string): string | undefined {
  const m = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html);
  return m ? decodeHtml(stripMarkup(m[1])).replace(/\s+/g, ' ').trim() : undefined;
}

// ---------- SSRF 地址判定（唯一实现：kernel/net-address）----------
// 这里只做 re-export，不再持有第二份网段表：`server/http/security.ts` 与 web_fetch 共用
// 同一套判定，改规则只改 `kernel/net-address.ts`，漂移即测试失败（见 ssrf-drift.spec.ts）。
export {
  ipv4ToNumber,
  ipv6ToGroups,
  embeddedIpv4,
  isReservedIpv4,
  isPrivateAddress,
} from '../../kernel/core-sdk/content';

/** 校验 URL 并返回同一次 DNS 查询结果；fetchDoc 将该地址集合传给 socket lookup。 */
export async function assertPublicUrl(raw: string): Promise<URL> {
  return (await resolvePublicTarget(raw)).url;
}

type ResolvedAddress = { address: string; family: number };

async function resolvePublicTarget(
  raw: string,
  resolver: (hostname: string) => Promise<ResolvedAddress[]> = (hostname) => dnsLookup(hostname, { all: true }),
): Promise<{ url: URL; addresses: ResolvedAddress[] }> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('URL 不合法');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`仅支持 http/https（当前 ${u.protocol}）`);
  // 部署模式决定私网豁免：local/trusted 下唯一使用者是本机用户，web_fetch 允许抓本机
  // 页面（本地开发服务器、内网文档站）；remote 下默认拦截，须显式 AGENT_ALLOW_PRIVATE_URLS=1。
  const mode = (process.env.MAHARNESS_MODE ?? 'local').trim().toLowerCase();
  const allowPrivate = mode !== 'remote' || process.env.AGENT_ALLOW_PRIVATE_URLS === '1';
  if (allowPrivate) {
    const host = stripBrackets(u.hostname);
    if (!host) throw new Error('URL 缺少主机名');
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolver(host);
    if (!addresses.length) throw new Error('域名无法解析');
    return { url: u, addresses };
  }
  const host = stripBrackets(u.hostname);
  if (!host) throw new Error('URL 缺少主机名');
  if (isIP(host)) {
    if (isPrivateAddress(host))
      throw new Error(
        '拒绝访问内网/保留地址（remote 部署模式下如需访问内网：在 web-agent/.env 中加入 AGENT_ALLOW_PRIVATE_URLS=1 并保存，热生效后重试）',
      );
    return { url: u, addresses: [{ address: host, family: isIP(host) }] };
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new Error(
      '拒绝访问内网主机名（remote 部署模式下如需访问内网：在 web-agent/.env 中加入 AGENT_ALLOW_PRIVATE_URLS=1 并保存，热生效后重试）',
    );
  }
  const recs = await resolver(host);
  if (recs.length === 0) throw new Error('域名无法解析');
  if (recs.some((r) => isPrivateAddress(r.address))) throw new Error('域名解析到内网地址（SSRF 拦截）');
  return { url: u, addresses: recs };
}

interface FetchedDoc {
  finalUrl: string;
  contentType: string;
  body: string;
  bytes: number;
  redirected: number;
}

/** 流式累积响应体：一旦累计字节越界就立刻 abort 掐断连接。
 *  旧实现是 `await res.arrayBuffer()` 之后再判长度——对**没有 content-length** 的响应
 *  （chunked / gzip 解码后膨胀）等于先把整包读进内存再拒绝，上限形同虚设；
 *  一个"无限流"端点就能把进程内存吃满（A3 附带项）。 */
async function readBodyCapped(res: UndiciResponse, limit: number, onOverLimit: () => void): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    const chunk = value as Uint8Array;
    total += chunk.byteLength;
    if (total > limit) {
      onOverLimit(); // 触发 signal.abort()：底层连接立即销毁
      await reader.cancel().catch(() => {
        /* 已中止，取消失败不影响结论 */
      });
      throw new Error(`响应过大（已读 ${total} 字节 > 上限 ${limit}，连接已中断）`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

/** 手动跟随重定向：每一跳都重新做 SSRF 校验和 DNS pinning（防 302 跳内网）
 *  maxBytes 默认取 FETCH_MAX_BYTES，留出可注入余量便于测试体积上限。 */
export async function fetchDoc(
  url: string,
  signal?: AbortSignal,
  maxBytes = FETCH_MAX_BYTES,
  deps: { resolveAddresses?: (hostname: string) => Promise<ResolvedAddress[]> } = {},
  accept = 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8',
): Promise<FetchedDoc> {
  let current = url;
  let hops = 0;
  for (;;) {
    const target = await resolvePublicTarget(current, deps.resolveAddresses);
    const u = target.url;
    const addressSet = new Set(target.addresses.map(({ address }) => address));
    // Arbitrary destinations stay direct so the validated IP is the socket peer;
    // SEARCH_PROXY is reserved for the fixed search-provider endpoints below.
    const dispatcher = new (loadUndici().Agent)({
      connect: {
        lookup: (hostname, options, callback) => {
          if (hostname !== u.hostname || !addressSet.size) {
            callback(new Error('连接主机与已校验主机不一致'), '', 0);
            return;
          }
          if (options.all) callback(null, target.addresses);
          else {
            const first = target.addresses[0];
            callback(null, first?.address ?? '', first?.family ?? 4);
          }
        },
      },
    });
    // 本跳专属的中止控制器：体积超限时用它主动断连（readBodyCapped 的 onOverLimit）
    const limitCtrl = new AbortController();
    const signals: AbortSignal[] = [AbortSignal.timeout(20000), limitCtrl.signal];
    if (signal) signals.push(signal);
    try {
      const res = await undiciFetch(u, {
        headers: { 'User-Agent': DDG_UA, Accept: accept },
        redirect: 'manual',
        signal: AbortSignal.any(signals),
        dispatcher,
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location');
        await res.body?.cancel().catch(() => {
          /* 忽略 */
        });
        if (!loc) throw new Error(`重定向缺少 Location（HTTP ${res.status}）`);
        current = new URL(loc, u).toString();
        hops++;
        if (hops > 5) throw new Error('重定向次数过多（>5）');
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {
          /* 忽略 */
        });
        if (res.status === 429) {
          throw Object.assign(new Error(`文献服务请求限流，请稍后重试（Retry-After: ${res.headers.get('retry-after') ?? '未提供'}）`), {
            status: res.status,
            retryAfter: res.headers.get('retry-after') ?? undefined,
          });
        }
        throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      }
      const cl = Number(res.headers.get('content-length') ?? '0');
      if (cl > maxBytes) {
        await res.body?.cancel().catch(() => {
          /* 忽略 */
        });
        throw new Error(`响应过大（${cl} 字节 > ${maxBytes}）`);
      }
      const buf = await readBodyCapped(res, maxBytes, () => limitCtrl.abort(new Error('响应超过体积上限')));
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      return { finalUrl: current, contentType, body: buf.toString('utf8'), bytes: buf.length, redirected: hops };
    } finally {
      await dispatcher.close();
    }
  }
}

// ---------- Tavily ----------

export function resolveSearchProvider(env: NodeJS.ProcessEnv = process.env): 'searxng' | 'tavily' | 'duckduckgo' {
  if (env.SEARXNG_BASE_URL) return 'searxng';
  if (env.TAVILY_API_KEY) return 'tavily';
  return 'duckduckgo';
}

export function parseSearxngResults(payload: unknown, max: number): SearchResult[] {
  const results = payload && typeof payload === 'object' ? (payload as { results?: unknown }).results : undefined;
  if (!Array.isArray(results)) return [];
  return results.slice(0, max).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as { title?: unknown; url?: unknown; content?: unknown; snippet?: unknown };
    if (typeof row.url !== 'string' || !row.url) return [];
    return [
      {
        title: typeof row.title === 'string' ? row.title : '',
        url: row.url,
        snippet:
          typeof row.content === 'string' ? row.content.slice(0, 500) : typeof row.snippet === 'string' ? row.snippet.slice(0, 500) : '',
      },
    ];
  });
}

async function searchSearxng(query: string, max: number): Promise<SearchResult[]> {
  const rawBase = process.env.SEARXNG_BASE_URL;
  if (!rawBase) throw new Error('SEARXNG_BASE_URL 未配置');
  let base: URL;
  try {
    base = new URL(rawBase);
  } catch {
    throw new Error('SEARXNG_BASE_URL 不是合法 URL');
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new Error('SEARXNG_BASE_URL 仅支持 http/https');
  if (base.username || base.password) throw new Error('SEARXNG_BASE_URL 不得包含凭据');
  const target = new URL('/search', base);
  target.searchParams.set('q', query);
  target.searchParams.set('format', 'json');
  target.searchParams.set('safesearch', '0');
  const dispatcher = getSearchDispatcher();
  const res = await undiciFetch(target, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
    ...(dispatcher ? { dispatcher } : {}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseSearxngResults(await res.json(), max);
}

async function searchTavily(query: string, max: number): Promise<SearchResult[]> {
  const dispatcher = getSearchDispatcher();
  const res = await undiciFetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: process.env.TAVILY_API_KEY,
      query,
      max_results: max,
      search_depth: 'basic',
    }),
    signal: AbortSignal.timeout(15000),
    ...(dispatcher ? { dispatcher } : {}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[] };
  return (json.results ?? []).slice(0, max).map((r) => ({
    title: r.title ?? '',
    url: r.url ?? '',
    snippet: (r.content ?? '').slice(0, 500),
  }));
}

// ---------- DuckDuckGo（HTML 解析，零依赖） ----------

const DDG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function searchDdg(query: string, max: number): Promise<SearchResult[]> {
  const dispatcher = getSearchDispatcher();
  const res = await undiciFetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': DDG_UA, Accept: 'text/html' },
    signal: AbortSignal.timeout(15000),
    ...(dispatcher ? { dispatcher } : {}),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  // M6 按结果块切分：以 result__a 锚点分段（锚点 → 下一锚点 = 一个结果块），
  // 块内分别提取 title/href/snippet——不共享正则游标，任一要素缺失只跳过该块，不再连锁错位
  const out: SearchResult[] = [];
  const anchorRe = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const anchors = [...html.matchAll(anchorRe)];
  for (let i = 0; i < anchors.length && out.length < max; i++) {
    const a = anchors[i];
    if (!a) break;
    const blockStart = a.index ?? 0;
    const blockEnd = anchors[i + 1]?.index ?? html.length;
    const block = html.slice(blockStart, blockEnd);
    const title = decodeHtml(stripTags(a[2] ?? ''));
    const href = a[1] ?? '';
    if (!title || !href) continue; // 块内要素缺失：跳过该块（不再污染后续配对）
    const sm = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    const snippet = sm ? decodeHtml(stripTags(sm[1] ?? '')) : '';
    out.push({ title, url: cleanDdgUrl(href), snippet });
  }
  return out;
}

/** DDG 链接多为跳转地址（//duckduckgo.com/l/?uddg=...），还原真实 URL */
function cleanDdgUrl(raw: string): string {
  let u = raw;
  const uddg = u.match(/[?&]uddg=([^&]+)/);
  if (uddg?.[1]) {
    try {
      u = decodeURIComponent(uddg[1]);
    } catch {
      /* 保留原样 */
    }
  }
  if (u.startsWith('//')) u = 'https:' + u;
  return decodeHtml(u);
}

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#x27;': "'",
  '&#39;': "'",
  '&nbsp;': ' ',
  '&#x2F;': '/',
  '&#47;': '/',
};

function decodeHtml(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|#x27|#39|nbsp|#x2F|#47);/g, (mm) => HTML_ENTITIES[mm] ?? mm);
}

function stripTags(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

import { registerSearchTools } from './register';
import type { SearchToolDeps } from './tools';

// ---------- 插件 ----------

export default {
  id: 'search',
  name: '联网搜索',
  version: '0.1.0',
  onLoad(ctx) {
    // v3.1 env 依赖声明：.env 变更（TAVILY_API_KEY / SEARCH_PROXY）→ reloadChanged 重载本插件
    ctx.watchEnv('TAVILY_API_KEY');
    ctx.watchEnv('SEARXNG_BASE_URL');
    ctx.watchEnv('SEARCH_PROXY');

    ctx.register({
      kind: 'persona',
      persona: {
        id: 'search-rules',
        name: '联网搜索规则',
        description: '约束 LLM 正确使用联网搜索',
        priority: 10,
        content: [
          '联网搜索规则：',
          '引用外部信息时标注来源，不编造链接或内容；单个页面用 web_fetch，多篇资料用 web_crawl。',
          '对时效性或争议性事实命题可用 research_verify 做多源交叉核验（区分支持/反驳/中立与独立域名共识度）。',
          'web_search / web_fetch / web_crawl 均支持 cache_mode（default|refresh|only）与 cache_ttl；web_fetch / web_crawl 拒绝内网地址与 file:// 协议。',
        ].join('\n'),
      },
    });

    const deps: SearchToolDeps = {
      runSearch: async (query, max) => {
        const source = resolveSearchProvider();
        if (source === 'searxng') return searchSearxng(query, max);
        if (source === 'tavily') return searchTavily(query, max);
        return searchDdg(query, max);
      },
      searchProvider: () => resolveSearchProvider(),
      fetchDoc,
      htmlToText,
      extractTitle,
      defaultTtlMs: SEARCH_TTL,
    };
    registerSearchTools(ctx, deps);

    ctx.logger.info(
      process.env.TAVILY_API_KEY
        ? '工具就绪: web_search（Tavily）+ web_fetch + web_crawl + research_verify'
        : '工具就绪: web_search（DuckDuckGo/SearXNG）+ web_fetch + web_crawl + research_verify',
    );
  },
} satisfies Plugin;
