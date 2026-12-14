/**
 * kernel/net-address.ts —— SSRF 地址判定的单一事实源
 *
 * 为什么放在内核：`core/search` 的 web_fetch 与 `server` 的 providers 边界都要判「这个地址
 * 能不能连」。两份等价实现一旦漂移，弱的那一份就是 SSRF 入口（A3/A5 的历史教训）。
 * 这里只放**纯函数**：不读配置、不碰网络、不依赖插件，调用方各自决定「是否豁免私网」。
 *
 * 判定纪律：解析不出来一律 fail-closed（true = 拒绝）。
 */
import { isIP } from 'node:net';

/** 点分十进制 IPv4 → 32 位无符号数；非法返回 null。
 *  只认 4 段十进制：不接受 0x7f.1、八进制、`2130706433` 这类"同一串多种解释"的写法
 *  （WHATWG URL 会把它们规范化，但规范化前不能靠它兜底）。 */
export function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

/** IPv6 字面量 → 8 个 16 位分组（高位在前）；非法返回 null。
 *  自己逐组解析（而不是只看字符串前缀）是修复 A3 的关键：
 *   - `::ffff:7f00:1`（WHATWG 把 `[::ffff:127.0.0.1]` 规范化成这个十六进制压缩形式）
 *     用 `slice(7)` 得到 `7f00:1`，既不是 IPv4 也不是完整 IPv6 → 旧实现落到最后一行判成公网；
 *   - `fe80::/10` 用 `startsWith('fe80')` 只覆盖 fe80–fe8f，漏掉 fe90…febf；
 *   - 6to4 / NAT64 的内嵌 IPv4 藏在**特定分组**里，必须拿到分组数值才能还原。 */
export function ipv6ToGroups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const pct = s.indexOf('%');
  if (pct >= 0) s = s.slice(0, pct); // 去掉 zone id（fe80::1%eth0）：它不改变所属网段
  if (!s) return null;
  // 尾部点分 IPv4（::ffff:127.0.0.1）先换成两个十六进制分组，之后按纯 IPv6 统一处理
  if (s.includes('.')) {
    const cut = s.lastIndexOf(':');
    if (cut < 0) return null;
    const v4 = ipv4ToNumber(s.slice(cut + 1));
    if (v4 === null) return null;
    s = `${s.slice(0, cut)}:${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const dd = s.indexOf('::');
  let head: string[], tail: string[], fill: number;
  if (dd >= 0) {
    if (s.indexOf('::', dd + 2) >= 0) return null; // 压缩符最多一个
    head = dd === 0 ? [] : s.slice(0, dd).split(':');
    tail = dd + 2 >= s.length ? [] : s.slice(dd + 2).split(':');
    fill = 8 - head.length - tail.length;
    if (fill < 1) return null; // `::` 至少代表一组零
  } else {
    head = s.split(':');
    tail = [];
    fill = 0;
    if (head.length !== 8) return null; // 非压缩形式必须写满 8 组
  }
  const groups: number[] = [];
  for (const p of [...head, ...new Array<string>(fill).fill('0'), ...tail]) {
    if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
    groups.push(parseInt(p, 16));
  }
  return groups;
}

/** IPv4 私网/保留段表（A3 补齐：100.64/10 CGNAT、198.18/15 基准测试、192.0.0/24、
 *  192.88.99/24 6to4 中继任播、224/4 组播、240/4 保留含有限广播） */
const V4_RESERVED: readonly (readonly [number, number])[] = [
  [0x0000_0000, 8], // 0.0.0.0/8     「本机」
  [0x0a00_0000, 8], // 10.0.0.0/8    私网
  [0x6440_0000, 10], // 100.64.0.0/10 CGNAT / Tailscale 等运营商级 NAT
  [0x7f00_0000, 8], // 127.0.0.0/8   环回
  [0xa9fe_0000, 16], // 169.254.0.0/16 链路本地（云 metadata 169.254.169.254）
  [0xac10_0000, 12], // 172.16.0.0/12 私网
  [0xc000_0000, 24], // 192.0.0.0/24  IETF 协议分配
  [0xc058_6300, 24], // 192.88.99.0/24 6to4 中继任播（已废弃，不可达）
  [0xc0a8_0000, 16], // 192.168.0.0/16 私网
  [0xc612_0000, 15], // 198.18.0.0/15 设备基准测试
  [0xe000_0000, 4], // 224.0.0.0/4   组播
  [0xf000_0000, 4], // 240.0.0.0/4   保留（含 255.255.255.255）
];

function inCidrV4(n: number, base: number, bits: number): boolean {
  const shift = 32 - bits;
  return n >>> shift === base >>> shift;
}

/** 命中 IANA 保留/私网 IPv4 段（32 位数值口径，避免正则漏段） */
export function isReservedIpv4(n: number): boolean {
  return V4_RESERVED.some(([base, bits]) => inCidrV4(n, base, bits));
}

/** IPv6 自身的保留段（内嵌 IPv4 的那几类先由 embeddedIpv4 还原，不在这里判） */
function isReservedV6(groups: number[]): boolean {
  const g0 = groups[0];
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地（含 fe90…febf，修掉旧实现的漏判）
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 组播
  // Teredo 2001:0000::/32：客户端 IPv4 异或后藏在末两组，外层前缀落在 2000::/3 内，
  // 只按前缀判就成公网。这里整段拒绝——Teredo 需要中继才可达，正常外呼用不到它。
  if (g0 === 0x2001 && groups[1] === 0) return true;
  // fail-closed：IANA 只把 2000::/3 分给全局单播，其余前缀（100::/64 discard-only、
  // 2001:2::/48 benchmarking、fec0::/16 site-local 等）都不该由外呼访问——与其逐段列举漏一段，
  // 不如"高 3 位不是 001 即拒绝"。（掩码必须是 0xe000 而非 0x2000：只比第 13 位会把 fe80/fec0
  // 这类 111x xxxx 前缀误判成公网。）
  return (g0 & 0xe000) !== 0x2000;
}

/** 从 IPv6 分组里还原本地内嵌的 IPv4（无内嵌返回 null）。
 *  这四类都是"把 v4 塞进 v6 地址"的转换机制，SSRF 判定的要害是：
 *  **外层 v6 前缀看着像公网，真正的目的地却是内网**，只看外层前缀必然被绕过。
 *   - `::/96` IPv4-compatible（已废弃但协议栈仍在解，`::7f00:1` == 127.0.0.1）
 *   - `::ffff:0:0/96` IPv4-mapped（A3 的绕过点：`::ffff:7f00:1` == 127.0.0.1）
 *   - `2002::/16` 6to4：第 2、3 组就是 v4（`2002:7f00:1::` == 127.0.0.1）
 *   - `64:ff9b::/96` NAT64 Well-Known Prefix：低 32 位是 v4
 *  Teredo（`2001::/32`）不还原内嵌 v4：它需要中继才可达，整段按保留处理（见 isReservedV6）。 */
export function embeddedIpv4(groups: number[]): number | null {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const headZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (headZero && (g5 === 0 || g5 === 0xffff)) return ((g6 << 16) | g7) >>> 0; // ::/96 与 ::ffff:0:0/96
  if (g0 === 0x2002) return ((g1 << 16) | g2) >>> 0; // 6to4
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return ((g6 << 16) | g7) >>> 0; // NAT64 64:ff9b::/96
  }
  return null;
}

/** 去掉 IPv6 字面量的方括号（`[::1]` → `::1`）；非 IPv6 原样返回。 */
export function stripBrackets(host: string): string {
  return host.replace(/^\[|\]$/g, '');
}

/** 统一判定：IP 字面量（带或不带 `[]`）是否属于私网/保留地址；true = 拒绝。
 *  解析不出来一律 true（fail-closed）——判定层拿不到确定结论时，宁可拒掉一次正常抓取，
 *  也不能放行一次内网探测。 */
export function isPrivateAddress(ip: string): boolean {
  const v = stripBrackets(ip).toLowerCase();
  const fam = isIP(v);
  if (fam === 4) {
    const n = ipv4ToNumber(v);
    return n === null ? true : isReservedIpv4(n);
  }
  if (fam === 6) {
    const groups = ipv6ToGroups(v);
    if (!groups) return true;
    const embedded = embeddedIpv4(groups);
    if (embedded !== null) return isReservedIpv4(embedded);
    return isReservedV6(groups);
  }
  return true; // 不是 IP 字面量：调用方应走 DNS 分支，这里不兜底
}

/** 地址判定是否放宽私网：local/trusted 模式唯一使用者是本机用户，默认放行；
 *  remote 模式下配置可能成为 SSRF 跳板，默认拦截，须显式 AGENT_ALLOW_PRIVATE_URLS=1。
 *  web_fetch 与 providers 共用同一条规则，避免「同一台机器两种语义」。 */
export function allowsPrivateUrls(env: NodeJS.ProcessEnv = process.env): boolean {
  const mode = (env.MAHARNESS_MODE ?? 'local').trim().toLowerCase();
  if (mode === 'remote') return env.AGENT_ALLOW_PRIVATE_URLS === '1';
  return true;
}
