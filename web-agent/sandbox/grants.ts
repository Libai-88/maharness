import { existsSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { DeniedResource, NetworkPolicySpec, SandboxEscalation, SandboxSpec } from './types';

interface Store {
  items: Map<string, SandboxEscalation>;
  grants: Map<string, Map<string, DeniedResource>>;
}

const KEY = Symbol.for('maharness.osSandbox.grants');

function store(): Store {
  const g = globalThis as typeof globalThis & { [KEY]?: Store };
  if (!g[KEY]) g[KEY] = { items: new Map(), grants: new Map() };
  return g[KEY]!;
}

function grantKeyOf(r: DeniedResource): string {
  return `${r.kind}:${r.value.toLowerCase()}:${r.operation}`;
}

export function submitEscalation(input: { sessionKey: string; deniedResource: DeniedResource; reason?: string }): SandboxEscalation {
  const s = store();
  for (const item of s.items.values()) {
    if (item.status === 'pending' && item.sessionKey === input.sessionKey && grantKeyOf(item.deniedResource) === grantKeyOf(input.deniedResource)) {
      return item;
    }
  }
  const item: SandboxEscalation = {
    id: randomUUID(),
    sessionKey: input.sessionKey.slice(0, 200),
    deniedResource: input.deniedResource,
    reason: (input.reason ?? '').slice(0, 500),
    status: 'pending',
    createdAt: Date.now(),
  };
  s.items.set(item.id, item);
  return item;
}

/** 用户批准/拒绝：批准只写入该会话该精确资源的授权，绝不影响其他会话或全局配置。 */
export function decideEscalation(id: string, approved: boolean): SandboxEscalation | null {
  const s = store();
  const item = s.items.get(id);
  if (!item || item.status !== 'pending') return item ?? null;
  item.status = approved ? 'approved' : 'rejected';
  item.decidedAt = Date.now();
  if (approved) {
    let map = s.grants.get(item.sessionKey);
    if (!map) {
      map = new Map();
      s.grants.set(item.sessionKey, map);
    }
    map.set(grantKeyOf(item.deniedResource), item.deniedResource);
  }
  return item;
}

export function listEscalations(): SandboxEscalation[] {
  return [...store().items.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 100);
}

export function listSessionGrants(sessionKey: string): DeniedResource[] {
  return [...(store().grants.get(sessionKey)?.values() ?? [])];
}

export function clearSessionGrants(sessionKey?: string): void {
  if (sessionKey) store().grants.delete(sessionKey);
  else store().grants.clear();
}

function mergeNetworkForGrant(n: NetworkPolicySpec | undefined, host: string, port: number | undefined): NetworkPolicySpec {
  const next: NetworkPolicySpec = { ...(n ?? { mode: 'proxy' }), mode: n?.mode === 'allow' ? 'proxy' : (n?.mode ?? 'proxy') };
  next.allowedHosts = [...(next.allowedHosts ?? [])];
  next.allowedLocalPorts = [...(next.allowedLocalPorts ?? [])];
  if (port !== undefined && (host === '127.0.0.1' || host === 'localhost' || host === '::1')) {
    if (!next.allowedLocalPorts.includes(port)) next.allowedLocalPorts.push(port);
  } else if (!next.allowedHosts.some((h) => h.toLowerCase() === host.toLowerCase())) {
    next.allowedHosts.push(host);
  }
  return next;
}

/** 把某会话已获批准的精确资源合并进执行 Spec（仅该精确路径/网络端点，绝不全局 YOLO）。 */
export function applySessionGrants(spec: SandboxSpec, sessionKey: string | undefined): SandboxSpec {
  if (!sessionKey) return spec;
  const grants = listSessionGrants(sessionKey);
  if (!grants.length) return spec;
  const writable = [...new Set([spec.cwd, ...(spec.writableDirs ?? [])])];
  let network: NetworkPolicySpec | undefined = spec.network ? { ...spec.network } : undefined;
  for (const g of grants) {
    if (g.kind === 'path') {
      // 若授权的是具体文件且文件存在，仅对该文件打 Low 标签（其余同目录文件仍不可写）；目录则放宽该目录。
      let target = g.value;
      try {
        if (existsSync(target) && statSync(target).isDirectory()) target = target;
      } catch {
        /* 保留原路径 */
      }
      if (!writable.some((w) => w.toLowerCase() === target.toLowerCase())) writable.push(target);
    } else if (g.kind === 'network') {
      const m = /^(.+):(\d+)$/.exec(g.value);
      const host = m?.[1] ?? g.value;
      const port = m ? Number(m[2]) : undefined;
      network = mergeNetworkForGrant(network, host, port);
    }
  }
  return { ...spec, writableDirs: writable, ...(network ? { network } : {}) };
}
