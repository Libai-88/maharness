/**
 * server/routes/security.ts —— 密钥掩码、SSRF 边界与安全重定向抓取
 * 这些函数决定"能连哪里、能把哪些头带出去"，属于安全边界，集中在一处，避免四处入口各写一遍。
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { allowsPrivateUrls, isPrivateAddress } from '../../kernel/net-address';

export function maskKey(key: string): string {
  if (!key) return '';
  return key.length <= 8 ? '****' : `${key.slice(0, 4)}****${key.slice(-4)}`;
}

// ---- H5 SSRF 防护：/api/providers/* 的 baseUrl 边界（判定实现见 kernel/net-address）----
// 地址判定与 web_fetch 共用同一份实现，本文件只保留「provider 这侧的策略与请求编排」：
// 豁免开关、DNS 解析后逐条校验、逐跳重定向复检、跨源剥凭据头。
// 判定漂移由 kernel/net-address.ts 单源保证，回归见 server/tests/ssrf.spec.ts。
export {
  ipv4ToNumber,
  ipv6ToGroups,
  embeddedIpv4,
  isReservedIpv4,
  isPrivateAddress,
  allowsPrivateUrls,
} from '../../kernel/net-address';

export interface PublicUrlCheckOptions {
  /** true = 放宽「地址是否私网」这一条（本机 Ollama 等）；协议白名单与格式校验照旧 */
  allowPrivate?: boolean;
}

type ResolvedAddress = { address: string; family: number };

async function resolveHttpTarget(
  raw: string,
  opts: PublicUrlCheckOptions = {},
  resolver: (hostname: string) => Promise<ResolvedAddress[]> = resolveHost,
): Promise<{ url: URL; addresses: ResolvedAddress[] }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('地址格式无效');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('仅支持 http/https 协议');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new Error('地址缺少主机名');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolver(host);
  if (!addresses.length) throw new Error('域名无法解析');
  if (!opts.allowPrivate && addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error(
      '不允许连接内网/环回/链路本地地址（连接本机模型或本地网关：在 web-agent/.env 中加入 AGENT_ALLOW_PRIVATE_URLS=1 并保存，热生效后重试）',
    );
  }
  return { url, addresses };
}

/** 校验 baseUrl：协议仅 http/https；主机名是 IP 字面量就直接判定，域名则 DNS 解析后逐条判定。
 *  allowPrivate 只放宽地址判定——放行本地地址不该顺带把 file:// 也放进来（A5 一致性项）。 */
export async function assertPublicHttpUrl(raw: string, opts: PublicUrlCheckOptions = {}): Promise<void> {
  if (opts.allowPrivate) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error('地址格式无效');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('仅支持 http/https 协议');
    if (!url.hostname) throw new Error('地址缺少主机名');
    return;
  }
  await resolveHttpTarget(raw, opts);
}

/** providers 各入口共用的校验：把「是否豁免」的决定收在这一个 helper 里（A5 一致性项） */
export async function assertProviderBaseUrl(raw: string): Promise<void> {
  await assertPublicHttpUrl(raw, { allowPrivate: allowsPrivateUrls() });
}

const REDIRECT_STATUS = [301, 302, 303, 307, 308];
/** 跨源跳转时要剥掉的凭据头（自己实现 follow，就得把 follow 内置的这条规则一并实现） */
const CREDENTIAL_HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'api-key', 'x-goog-api-key'];

function withoutCredentials(h: RequestInit['headers']): Headers {
  const out = new Headers(h);
  for (const k of CREDENTIAL_HEADERS) out.delete(k);
  return out;
}

export interface GuardedFetchDeps {
  /** 单跳校验器；默认 assertProviderBaseUrl（含 AGENT_ALLOW_PRIVATE_URLS 豁免）。测试可注入。 */
  assertUrl?: (raw: string) => Promise<void>;
  /** 可控解析器供确定性网络测试使用；生产默认使用同一解析结果完成校验和连接。 */
  resolveAddresses?: (hostname: string) => Promise<ResolvedAddress[]>;
  /** 最多跟随几跳（与 core/search 的 fetchDoc 一致，默认 5），超限报错 */
  maxHops?: number;
}

/** 全局 fetch 的响应类型。本文件顶部 `import type { Response } from 'express'`（sse 用的那个）
 *  占用了 `Response` 这个名字，直接写 Response 会被解析成 Express 的响应对象。 */
export type FetchResponse = Awaited<ReturnType<typeof fetch>>;

/** fetch + redirect:'manual' + 逐跳复用同一 SSRF 校验（缺陷 A5 的主缺口）。
 *  默认 `redirect:'follow'` 时 undici 自己跟随 30x，**重定向目标一行校验都不过**：
 *  baseUrl 指向公网端点，让它 302 → http://127.0.0.1:9200/_search，
 *  /api/providers/models 会把响应体解析后回吐给前端（可读型 SSRF），/test 则是盲 SSRF。
 *  这里自己逐跳走：每一跳先过 assertUrl 再发请求，超过 maxHops 直接拒绝。
 *  默认路径将 DNS 解析结果同时用于地址校验和 socket lookup，避免校验/连接间重解析。 */
function createPinnedDispatcher(
  AgentCtor: typeof import('undici').Agent,
  target: { url: URL; addresses: ResolvedAddress[] },
): import('undici').Agent {
  const pinned = new Set(target.addresses.map(({ address }) => address));
  return new AgentCtor({
    connect: {
      lookup: (hostname, options, callback) => {
        if (hostname !== target.url.hostname || !pinned.size) {
          callback(new Error('连接主机与已校验主机不一致'), '', 0);
          return;
        }
        const addresses = target.addresses as [ResolvedAddress, ...ResolvedAddress[]];
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
    },
  });
}

interface RedirectState {
  current: string;
  headers: RequestInit['headers'];
  method: string;
  body: RequestInit['body'];
  hops: number;
}

async function advanceRedirectHop(res: FetchResponse, state: RedirectState, firstOrigin: string, maxHops: number): Promise<RedirectState> {
  const loc = res.headers.get('location');
  await res.body?.cancel().catch(() => {
    /* 跳转响应不消费，但要释放连接 */
  });
  if (!loc) throw new Error(`重定向缺少 Location（HTTP ${res.status}）`);
  let next: URL;
  try {
    next = new URL(loc, state.current);
  } catch {
    throw new Error(`重定向地址非法：${loc}`);
  }
  const hops = state.hops + 1;
  if (hops > maxHops) throw new Error(`重定向次数过多（>${maxHops}）`);
  const headers = next.origin !== firstOrigin ? withoutCredentials(state.headers) : state.headers;
  // 与浏览器/fetch 规范一致的跳转改写：303、以及 301/302 的 POST → GET 且丢弃请求体
  const rewriteToGet = res.status === 303 || ((res.status === 301 || res.status === 302) && state.method === 'POST');
  return {
    current: next.toString(),
    headers,
    method: rewriteToGet ? 'GET' : state.method,
    body: rewriteToGet ? undefined : state.body,
    hops,
  };
}

export async function fetchWithPublicRedirects(url: string, init: RequestInit = {}, deps: GuardedFetchDeps = {}): Promise<FetchResponse> {
  const assertUrl = deps.assertUrl ?? assertProviderBaseUrl;
  const maxHops = deps.maxHops ?? 5;
  const firstOrigin = new URL(url).origin;
  // undici 体积较大（>1MB）：只在真正发起受保护的外部抓取时加载，避免拖慢服务/桌面端启动。
  const { Agent, fetch: undiciFetch } = await import('undici');
  let state: RedirectState = {
    current: url,
    headers: init.headers,
    method: (init.method ?? 'GET').toUpperCase(),
    body: init.body,
    hops: 0,
  };
  for (;;) {
    let target: { url: URL; addresses: ResolvedAddress[] };
    if (deps.assertUrl) {
      await assertUrl(state.current);
      target = await resolveHttpTarget(state.current, { allowPrivate: true }, deps.resolveAddresses ?? resolveHost);
    } else {
      target = await resolveHttpTarget(state.current, { allowPrivate: allowsPrivateUrls() }, deps.resolveAddresses ?? resolveHost);
    }
    const dispatcher = createPinnedDispatcher(Agent, target);
    let res: FetchResponse;
    try {
      res = (await undiciFetch(target.url.toString(), {
        ...init,
        headers: state.headers as import('undici').HeadersInit,
        method: state.method,
        body: state.body as import('undici').BodyInit | undefined,
        redirect: 'manual',
        dispatcher,
      } as import('undici').RequestInit)) as unknown as FetchResponse;
    } catch (error) {
      await dispatcher.close();
      throw error;
    }
    if (!REDIRECT_STATUS.includes(res.status)) {
      void dispatcher.close();
      return res;
    }
    await dispatcher.close();
    state = await advanceRedirectHop(res, state, firstOrigin, maxHops);
  }
}

async function resolveHost(hostname: string): Promise<ResolvedAddress[]> {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return [{ address: host, family: isIP(host) }];
  return lookup(host, { all: true });
}
