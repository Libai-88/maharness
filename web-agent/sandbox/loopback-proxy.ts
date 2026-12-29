import http from 'node:http';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { isIP, BlockList } from 'node:net';
import { recordSandboxBlock } from './runtime-registry';

const blockList = new BlockList();
blockList.addSubnet('0.0.0.0', 8, 'ipv4');
blockList.addSubnet('169.254.0.0', 16, 'ipv4'); // 云元数据与链路本地（含 169.254.169.254）
blockList.addSubnet('fe80::', 10, 'ipv6');
blockList.addSubnet('fc00::', 7, 'ipv6');
blockList.addSubnet('ff00::', 8, 'ipv6');

function isMetadataHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === '169.254.169.254' || h === 'metadata.google.internal' || h.startsWith('169.254.') || h.startsWith('fe80:');
}

function isLoopback(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
}

function isPrivateIp(ip: string): boolean {
  const family = isIP(ip);
  if (!family) return true;
  if (blockList.check(ip, family === 6 ? 'ipv6' : 'ipv4')) return true;
  if (family === 4) {
    return (
      ip.startsWith('10.') ||
      ip.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
      isLoopback(ip)
    );
  }
  return ip === '::1';
}

function matchesAllowedHost(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase();
  return allowed.some((entry) => {
    const rule = entry.toLowerCase().replace(/^\./, '');
    return h === rule || h.endsWith(`.${rule}`);
  });
}

export interface ProxyPolicy {
  mode: 'proxy' | 'deny';
  allowedHosts?: string[];
  allowedLocalPorts?: number[];
}

/** 判定目标是否允许：硬黑名单（元数据/链路本地）永不放行；回环仅放行显式本地端口；私网仅放行显式 allowedHosts 精确 IP。 */
export async function evaluateProxyTarget(host: string, port: number, policy: ProxyPolicy): Promise<{ ok: boolean; ip?: string; reason?: string }> {
  const cleanHost = host.replace(/^\[|\]$/g, '');
  if (isMetadataHost(cleanHost)) return { ok: false, reason: 'metadata-or-link-local-blocked' };
  if (isLoopback(cleanHost)) {
    if (policy.mode === 'proxy' && (policy.allowedLocalPorts ?? []).includes(port)) return { ok: true, ip: cleanHost === 'localhost' ? '127.0.0.1' : cleanHost };
    return { ok: false, reason: 'loopback-port-not-allowed' };
  }
  if (policy.mode === 'deny') return { ok: false, reason: 'network-denied-by-policy' };
  const allowed = policy.allowedHosts ?? [];
  if (isIP(cleanHost)) {
    if (!isPrivateIp(cleanHost)) return { ok: true, ip: cleanHost };
    return allowed.includes(cleanHost) ? { ok: true, ip: cleanHost } : { ok: false, reason: 'private-ip-blocked' };
  }
  if (allowed.length > 0 && !matchesAllowedHost(cleanHost, allowed)) return { ok: false, reason: 'host-not-in-allowlist' };
  const addrs = await lookup(cleanHost, { all: true }).catch(() => []);
  if (!addrs.length) return { ok: false, reason: 'dns-unresolved' };
  if (addrs.some((a) => isPrivateIp(a.address))) return { ok: false, reason: 'dns-resolves-to-private' };
  return { ok: true, ip: addrs[0]!.address };
}

function denyBody(host: string, port: number, reason?: string): string {
  return JSON.stringify({
    code: 'SANDBOX_DENIED',
    error: `沙箱网络策略拒绝访问 ${host}:${port}（${reason ?? 'denied'}）`,
    deniedResource: { kind: 'network', value: `${host}:${port}`, operation: 'connect' },
  });
}

function sendHttpDeny(res: http.ServerResponse, host: string, port: number, reason?: string): void {
  recordSandboxBlock('network');
  const body = denyBody(host, port, reason);
  res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

export interface LoopbackProxyHandle {
  port: number;
  close: () => Promise<void>;
}

export async function startLoopbackProxy(policy: ProxyPolicy): Promise<LoopbackProxyHandle> {
  const server = http.createServer((req, res) => {
    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }
    const port = target.port ? Number(target.port) : 80;
    void evaluateProxyTarget(target.hostname, port, policy).then((verdict) => {
      if (!verdict.ok) {
        sendHttpDeny(res, target.hostname, port, verdict.reason);
        return;
      }
      const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: target.host };
      delete headers['proxy-authorization'];
      delete headers['proxy-connection'];
      const upstream = http.request(
        { host: verdict.ip, port, method: req.method, path: `${target.pathname}${target.search}`, headers, timeout: 15000 },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        },
      );
      upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
      upstream.on('error', (err) => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
        res.end(`Bad Gateway: ${err.message}`);
      });
      req.pipe(upstream);
    });
  });

  server.on('connect', (req, clientSocket, head) => {
    const raw = req.url ?? '';
    const idx = raw.lastIndexOf(':');
    const host = idx > 0 ? raw.slice(0, idx) : raw;
    const port = idx > 0 ? Number(raw.slice(idx + 1)) : 443;
    void evaluateProxyTarget(host, port, policy).then((verdict) => {
      if (!verdict.ok || !verdict.ip) {
        recordSandboxBlock('network');
        clientSocket.write(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${denyBody(host, port, verdict.reason)}`);
        clientSocket.destroy();
        return;
      }
      const remote = net.connect({ host: verdict.ip, port });
      remote.on('connect', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        remote.pipe(clientSocket);
        clientSocket.pipe(remote);
      });
      const closeBoth = () => {
        remote.destroy();
        clientSocket.destroy();
      };
      remote.on('error', closeBoth);
      clientSocket.on('error', closeBoth);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
