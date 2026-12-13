/**
 * MCP 安全辅助：env 最小透传、HTTP 头、审批门与 SSRF/私网校验。
 *
 * 这些函数被 stdio/http 传输与工具包装共同使用；放在独立模块是为了让安全面
 * 可以单独测试，也避免传输层反向依赖插件入口。
 */
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import type { ServerCfg } from './protocol';

/**
 * stdio 子进程默认透传的变量白名单（**小写比对，大小写不敏感**）。
 * 判据：缺它子进程跑不起来，或它本身无凭据价值。密钥/代理/内核配置一律不在此列，
 * 需要时走 cfg.env 显式声明。Windows 上 npx/cmd 的可执行文件解析靠 PATH + PATHEXT，
 * node 的 DNS/加密子系统靠 SystemRoot/WINDIR，cmd 靠 COMSPEC——均为运行必需。
 */
const ENV_ALLOWLIST = new Set([
  // --- 进程/可执行文件解析（win32 起 npx 的关键）---
  'path',
  'pathext',
  'comspec',
  'systemroot',
  'windir',
  'systemdrive',
  // --- 用户/临时目录（npm/node/python 写缓存与读配置）---
  'home',
  'userprofile',
  'homedrive',
  'homepage',
  'temp',
  'tmp',
  'appdata',
  'localappdata',
  'allusersprofile',
  'programdata',
  'programfiles',
  'programfiles(x86)',
  'programw6432',
  // --- 语言/时区/终端（输出编码与排序）---
  'lang',
  'lc_all',
  'lc_messages',
  'lc_numeric',
  'tz',
  'term',
  'terminfo',
  // --- Linux/macOS 桌面与 XDG 目录（playwright 类 server 需要 DISPLAY）---
  'display',
  'wayland_display',
  'xdg_config_home',
  'xdg_data_home',
  'xdg_cache_home',
  'xdg_runtime_dir',
]);

/**
 * 构造 stdio 子进程的 env（纯函数，不碰 process.env 之外的世界）。
 *  - 默认：只透传 ENV_ALLOWLIST 命中的变量（保留父进程原始大小写键名）+ cfg.env；
 *  - cfg.inheritEnv === true：全量透传（向后兼容逃生口）+ cfg.env 覆盖。
 * 导出仅为可测性：security.spec.ts 需在不真实 spawn 的前提下断言透传集合。
 */
export function buildSpawnEnv(cfg: ServerCfg, parentEnv: Record<string, string | undefined> = process.env): Record<string, string> {
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(cfg.env ?? {})) {
    if (v !== undefined) extra[k] = String(v);
  }
  if (cfg.inheritEnv) return { ...(parentEnv as Record<string, string>), ...extra };
  const picked: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(parentEnv)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (!ENV_ALLOWLIST.has(lower) || seen.has(lower)) continue; // 同名多大小写时取先出现者
    seen.add(lower);
    picked[key] = value;
  }
  return { ...picked, ...extra };
}

/** 构造 MCP HTTP 请求头（纯函数，便于验证令牌来源与头注入边界）。 */
export function buildHttpHeaders(
  cfg: Pick<ServerCfg, 'headers' | 'auth'>,
  env: Record<string, string | undefined> = process.env,
  tokenOverride?: string,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(cfg.headers ?? {})) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)) throw new Error(`MCP 请求头名称非法: ${key}`);
    if (/[\r\n]/.test(String(value))) throw new Error(`MCP 请求头值不得包含换行: ${key}`);
    headers[key] = String(value);
  }
  if (cfg.auth?.type === 'bearer') {
    const token = tokenOverride || (cfg.auth.tokenEnv ? env[cfg.auth.tokenEnv] : cfg.auth.token);
    if (!token) throw new Error(`MCP Bearer 令牌未配置: ${cfg.auth.tokenEnv ?? '(auth.token)'}`);
    if (/[\r\n]/.test(token)) throw new Error('MCP Bearer 令牌不得包含换行');
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * MCP 工具审批门判定（纯函数）。内核里没有"按 risk 自动挂起"的机制——唯一门是
 * `approval` / `assessApproval`，所以 risk 标签不构成防护：默认必须要求审批。
 * 逃生口：cfg.approval === false（严格 false，缺失/true 都需要审批）。
 * 导出仅为可测性。
 */
export function assessApprovalGate(
  cfg: Pick<ServerCfg, 'approval'>,
  toolName = '',
): { approval: boolean; needsApproval: boolean; reason: string } {
  const approval = cfg.approval !== false;
  return {
    approval,
    needsApproval: approval,
    reason: approval ? `MCP 外部工具${toolName ? `「${toolName}」` : ''}默认需用户审批（外部 server 的代码/数据不受本内核约束）` : '',
  };
}

/** 首段即私网/环回/组播/保留的 IPv4 地址。 */
function isPrivateFirstOctet(a: number): boolean {
  return a === 0 || a === 10 || a === 127 || a >= 224;
}

/** 首段为特殊用途段时的第二、三段判定。 */
function isPrivateV4Range(a: number, b: number, c: number): boolean {
  if (a === 100) return b >= 64 && b <= 127; // 100.64.0.0/10 CGNAT（Tailscale 等）
  if (a === 169) return b === 254; // 链路本地（云 metadata 169.254.169.254）
  if (a === 172) return b >= 16 && b <= 31;
  if (a === 192) return (b === 0 && c === 0) || b === 168; // 192.0.0.0/24 与 192.168.0.0/16
  if (a === 198) return b === 18 || b === 19; // 198.18.0.0/15 基准测试
  return false;
}

/** IPv4 私网/环回/链路本地/保留段判定（入参为四段数字） */
function isPrivateV4Octets(o: number[]): boolean {
  if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true; // 无法解析 → fail closed
  const [a = 0, b = 0, c = 0] = o;
  return isPrivateFirstOctet(a) || isPrivateV4Range(a, b, c);
}

/** 把 IPv6 文本展开成 8 组 16 位数（支持 :: 压缩与末尾内嵌 IPv4 点分形式） */
function v6Groups(addr: string): number[] | null {
  let s = addr.toLowerCase().split('%')[0] ?? ''; // 丢弃 zone id（fe80::1%eth0）
  const mapped = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (mapped) {
    // ::ffff:127.0.0.1 → ::ffff:7f00:1（与 WHATWG URL 规范化后的形态统一）
    const o = mapped[1]!.split('.').map(Number);
    if (o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hex = [((o[0]! << 8) | o[1]!).toString(16), ((o[2]! << 8) | o[3]!).toString(16)];
    s = s.slice(0, s.length - mapped[1]!.length) + hex.join(':');
  }
  const toNums = (gs: string[]): number[] | null => {
    const out: number[] = [];
    for (const g of gs) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out.length === 8 ? out : null;
  };
  const dbl = s.indexOf('::');
  if (dbl >= 0) {
    const head = s.slice(0, dbl).split(':').filter(Boolean);
    const tail = s
      .slice(dbl + 2)
      .split(':')
      .filter(Boolean);
    if (head.length + tail.length > 7) return null;
    return toNums([...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]);
  }
  return toNums(s.split(':'));
}

/** 把 IPv6 组里内嵌的 IPv4 还原出来；不是已知内嵌形态返回 null。 */
function embeddedV4(g: number[]): number[] | null {
  const octetsFrom = (hi: number, lo: number) => [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255];
  const zeroHead = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  if (zeroHead && (g[5] === 0xffff || g[5] === 0)) return octetsFrom(g[6]!, g[7]!); // ::ffff:/96 与 ::/96
  if (g[0] === 0x2002) return octetsFrom(g[1]!, g[2]!); // 6to4 2002::/16 内嵌 IPv4
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return octetsFrom(g[6]!, g[7]!); // NAT64 64:ff9b::/96
  }
  return null;
}

/** IPv6 组分类：内嵌 IPv4、Teredo、ULA、链路本地、组播与全局单播。 */
function isPrivateV6Groups(g: number[]): boolean {
  const v4 = embeddedV4(g);
  if (v4) return isPrivateV4Octets(v4);
  if (g[0] === 0 && g[1] === 0) return true; // ::/8（含 ::1、未指定地址）
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo 2001:0000::/32
  const first = g[0]!;
  if ((first & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // 链路本地 fe80::/10
  if ((first & 0xff00) === 0xff00) return true; // 组播 ff00::/8
  return (first & 0xe000) !== 0x2000; // 非 2000::/3 全局单播 → 保留段，拒绝
}

/**
 * 判断地址是否为"内网/环回/链路本地/保留"（决定拒绝连接）。
 * 覆盖 A3/A5 同族绕过：`::ffff:7f00:1`（= 127.0.0.1）、`::ffff:a9fe:a9fe`（云 metadata）、
 * 6to4（2002::/16）、NAT64（64:ff9b::/96）、Teredo（2001::/32）内嵌 IPv4 全部还原后再判；
 * 只有 2000::/3 全局单播算公网——**解析不了就按私网拒绝（fail closed）**。
 * 导出仅为可测性。
 */
export function isPrivateHostAddress(addr: string): boolean {
  const a = (addr ?? '')
    .replace(/^\[+|\]+$/g, '')
    .trim()
    .toLowerCase();
  if (!a) return true;
  if (!a.includes(':')) {
    const o = a.split('.').map(Number);
    return o.length !== 4 ? true : isPrivateV4Octets(o);
  }
  const g = v6Groups(a);
  return g ? isPrivateV6Groups(g) : true; // 非法/片段形式 → 拒绝（A3 的 7f00:1 落这里）
}

/**
 * MCP HTTP 端点校验：仅 http/https，且拒绝解析到内网/环回/链路本地（与 search、
 * providers 两处防护对齐）。放行本机端点的逃生口：cfg.allowPrivate 或 AGENT_ALLOW_PRIVATE_URLS=1。
 * 自带精简实现（不复用 server/routes/shared.ts，避免跨层耦合与写范围冲突）。
 * opts 仅为可测性注入（不联网、不打 DNS）。
 */
export async function assertSafeMcpUrl(
  raw: string,
  opts: { resolve?: (host: string) => Promise<string[]>; allowPrivate?: boolean } = {},
): Promise<URL> {
  return (await resolveSafeMcpTarget(raw, opts)).url;
}

export interface SafeMcpTarget {
  url: URL;
  addresses: { address: string; family: number }[];
}

/** 与 assertSafeMcpUrl 同源，但把 DNS 结果带出来供 socket 层钉死，避免二次解析。 */
export async function resolveSafeMcpTarget(
  raw: string,
  opts: { resolve?: (host: string) => Promise<string[]>; allowPrivate?: boolean } = {},
): Promise<SafeMcpTarget> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('MCP url 地址格式无效');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`仅支持 http/https（当前 ${u.protocol}）`);
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new Error('MCP url 缺少主机名');
  const allowPrivate = opts.allowPrivate ?? process.env.AGENT_ALLOW_PRIVATE_URLS === '1';
  const resolve = opts.resolve
    ? async (h: string) => (await opts.resolve!(h)).map((address) => ({ address, family: isIP(address) }))
    : async (h: string) => (await lookup(h, { all: true })).map((r) => ({ address: r.address, family: r.family }));
  if (isIP(host)) {
    if (!allowPrivate && isPrivateHostAddress(host)) throw new Error('拒绝访问内网/回环/链路本地地址');
    return { url: u, addresses: [{ address: host, family: isIP(host) }] };
  }
  if (host === 'localhost' || /\.(localhost|internal|local|home\.arpa)$/i.test(host)) {
    throw new Error('拒绝访问内网主机名');
  }
  if (allowPrivate) {
    const addrs = await resolve(host);
    return { url: u, addresses: addrs };
  }
  const addrs = await resolve(host);
  if (!addrs.length) throw new Error('MCP url 域名无法解析');
  if (addrs.some((entry) => isPrivateHostAddress(entry.address))) throw new Error('域名解析到内网地址（SSRF 拦截）');
  return { url: u, addresses: addrs };
}
