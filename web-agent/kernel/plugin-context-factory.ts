/** 插件上下文与私有存储/出站工厂（把插件副作用收束进 EffectScope 逆元栈的纯跨插件机制）。 */
import { EventBus } from './bus';
import { capabilityName } from './capability-identity';
import { assertCapabilityPermission, capabilityDiscoveryOf, manifestLimit } from './plugin-manifest';
import type { ServiceRegistry } from './plugin-service-registry';
import type { PluginInstance, ProviderBinding } from './plugin-loader-types';
import type { EffectScope } from './scope';
import type { Capability, EventListener, PluginBus, PluginContext, PluginManifest, ToolDef } from './types';
import { makePluginOutbound, makePluginStorage, makeResources } from './plugin-loader-types';
export type PluginLoaderContextBase = Omit<
  PluginContext,
  | 'pluginId'
  | 'register'
  | 'logger'
  | 'bus'
  | 'on'
  | 'provide'
  | 'inject'
  | 'onCapabilities'
  | 'watchConfig'
  | 'watchEnv'
  | 'configWith'
  | 'effect'
  | 'storage'
  | 'outbound'
> & { budget: unknown };
interface ContextFactoryHost {
  bus: EventBus;
  ctxBase: PluginLoaderContextBase;
  policy?: {
    capability?(cap: Capability, manifest: PluginManifest): void;
    service?(key: string, manifest: PluginManifest): void;
    resolve?(key: string): unknown;
    subscribe?(key: string, callback: (value: unknown) => void): () => void;
    subscribeCapabilities?(kind: Capability['kind'], callback: () => void): () => void;
    changed?(kind: Capability['kind']): void;
  };
  toolCallWindows: Map<string, number[]>;
  activeToolCalls: Map<string, number>;
  services: ServiceRegistry;
}
function wrapToolQuota(host: ContextFactoryHost, inst: PluginInstance, cap: Extract<Capability, { kind: 'tool' }>): ToolDef['handler'] {
  const original = cap.tool.handler;
  const maxPerMinute = manifestLimit(inst.manifest.limits?.maxToolCallsPerMinute);
  const maxConcurrent = manifestLimit(inst.manifest.limits?.maxConcurrentToolCalls);
  if (!maxPerMinute && !maxConcurrent) return original;
  const pluginId = inst.manifest.id;
  return async (args, tctx) => {
    const tenantId = tctx.tenantId ?? 'default';
    const rateKey = `${pluginId}\u0000${tenantId}`;
    const now = Date.now();
    if (maxPerMinute) {
      const window = (host.toolCallWindows.get(rateKey) ?? []).filter((ts) => now - ts < 60_000);
      if (window.length >= maxPerMinute) {
        host.bus.emit(
          EventBus.event('plugin.quota.denied', {
            pluginId,
            tenantId,
            tool: cap.tool.name,
            quota: 'maxToolCallsPerMinute',
            limit: maxPerMinute,
          }),
        );
        return { ok: false, error: `插件 ${pluginId} 在租户 ${tenantId} 的工具调用频率超出配额（${maxPerMinute}/分钟）` };
      }
      window.push(now);
      host.toolCallWindows.set(rateKey, window);
    }
    const active = host.activeToolCalls.get(pluginId) ?? 0;
    if (maxConcurrent && active >= maxConcurrent) {
      host.bus.emit(
        EventBus.event('plugin.quota.denied', {
          pluginId,
          tenantId,
          tool: cap.tool.name,
          quota: 'maxConcurrentToolCalls',
          limit: maxConcurrent,
        }),
      );
      return { ok: false, error: `插件 ${pluginId} 的并发工具调用超出配额（${maxConcurrent}）` };
    }
    host.activeToolCalls.set(pluginId, active + 1);
    try {
      return await original(args, tctx);
    } finally {
      const left = (host.activeToolCalls.get(pluginId) ?? 1) - 1;
      if (left > 0) host.activeToolCalls.set(pluginId, left);
      else host.activeToolCalls.delete(pluginId);
    }
  };
}
function capabilityLabel(cap: Capability): string | undefined {
  if (cap.kind === 'tool') return cap.tool.name;
  if (cap.kind === 'command') return cap.command.name;
  if (cap.kind === 'provider') return cap.provider.id;
  return undefined;
}
function registerCapability(host: ContextFactoryHost, inst: PluginInstance, scope: EffectScope, cap: Capability): () => void {
  host.policy?.capability?.(cap, inst.manifest);
  try {
    assertCapabilityPermission(inst.manifest, cap);
  } catch (err) {
    const name = capabilityName(cap);
    const reason = err instanceof Error ? err.message : String(err);
    host.bus.emit(EventBus.event('plugin.permission.denied', { pluginId: inst.manifest.id, kind: cap.kind, name, reason }));
    throw err;
  }
  if (cap.kind === 'tool') {
    const d = capabilityDiscoveryOf(inst.manifest, cap.tool.name);
    const p = cap.tool.discovery ?? {};
    const k = [...new Set([...(p.keywords ?? []), ...d.flatMap((x) => [x.name, ...(x.aliases ?? [])])])].filter(Boolean);
    cap.tool.discovery = {
      ...p,
      pluginId: p.pluginId ?? inst.manifest.id,
      pluginVersion: p.pluginVersion ?? inst.manifest.version,
      ...(k.length ? { keywords: k } : {}),
      ...(d.length && !p.capabilities?.length ? { capabilities: d } : {}),
    } as ToolDef['discovery'];
    cap.tool.handler = wrapToolQuota(host, inst, cap);
  }
  inst.caps.push(cap);
  if (cap.kind === 'service' && inst.state === 'started') host.services.registerServiceCap(inst, cap.service.id, cap.service.instance);
  host.services.notifyCapSet(cap.kind);
  host.bus.emit(EventBus.event('plugin.capability', { pluginId: inst.manifest.id, kind: cap.kind, name: capabilityLabel(cap) }));
  const inverse = () => {
    const i = inst.caps.indexOf(cap);
    if (i >= 0) {
      inst.caps.splice(i, 1);
      if (cap.kind === 'service') host.services.withdraw(`service:${cap.service.id}`, inst);
      host.services.notifyCapSet(cap.kind);
    }
  };
  const remove = scope.add(inverse);
  return () => {
    remove();
    inverse();
  };
}
function readOverride(layer: Record<string, unknown>, key: string): unknown {
  if (Object.hasOwn(layer, key)) return layer[key];
  let value: unknown = layer;
  for (const part of key.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}
function getContextConfig<T>(base: ContextFactoryHost['ctxBase']['config'], inst: PluginInstance, key: string, def?: T): T {
  for (let i = inst.configOverrides.length - 1; i >= 0; i--) {
    const value = readOverride(inst.configOverrides[i], key);
    if (value !== undefined && value !== null) return value as T;
  }
  return base.get(key, def);
}
function stableStringify(value: unknown): string {
  if (value === undefined) return '∅';
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${k}:${stableStringify(o[k])}`)
      .join(',')}}`;
  }
  return String(value);
}
function flattenConfig(node: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    if (prefix) out[prefix] = node;
    return out;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flattenConfig(v, p, out);
    else out[p] = v;
  }
  return out;
}
function configSignature(base: ContextFactoryHost['ctxBase']['config'], inst: PluginInstance, key: string): string {
  if (key === '*' || key.endsWith('.*')) {
    const prefix = key === '*' ? '' : key.slice(0, -2);
    const pick = (flat: Record<string, unknown>) => {
      const hits: Record<string, unknown> = {};
      for (const [p, v] of Object.entries(flat)) if (!prefix || p === prefix || p.startsWith(prefix + '.')) hits[p] = v;
      return hits;
    };
    const snap = (base as unknown as { snapshot?: () => Record<string, unknown> }).snapshot;
    const global = pick(snap ? snap() : {});
    const layers = inst.configOverrides.map((layer) => pick(flattenConfig(layer)));
    return stableStringify(Object.assign({}, global, ...layers));
  }
  return stableStringify(getContextConfig(base, inst, key));
}
function makeConfigFacade(host: ContextFactoryHost, inst: PluginInstance) {
  const base = host.ctxBase.config;
  return {
    get: <T>(key: string, def?: T): T => getContextConfig(base, inst, key, def),
    set: (key: string, value: unknown) => base.set(key, value),
    persist: (key: string, value: unknown) => {
      const c = base as typeof base & { setPersistent?: (k: string, v: unknown) => void };
      if (typeof c.setPersistent === 'function') c.setPersistent(key, value);
      else c.set(key, value);
    },
    section: (pluginId: string) => {
      const out = { ...base.section(pluginId) };
      for (const layer of inst.configOverrides) {
        const value = readOverride(layer, pluginId);
        if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(out, value);
      }
      return out;
    },
    watch: (pattern: string, cb: (key: string, value: unknown) => void) => base.watch(pattern, cb),
  };
}
function configWithLayer(inst: PluginInstance, scope: EffectScope, overrides: Record<string, unknown>): () => void {
  const layer = { ...overrides };
  inst.configOverrides.push(layer);
  const remove = scope.add(() => {
    const i = inst.configOverrides.indexOf(layer);
    if (i >= 0) inst.configOverrides.splice(i, 1);
  });
  return () => {
    remove();
    const i = inst.configOverrides.indexOf(layer);
    if (i >= 0) inst.configOverrides.splice(i, 1);
  };
}
function provideService(
  host: ContextFactoryHost,
  inst: PluginInstance,
  scope: EffectScope,
  key: string,
  value: unknown,
  priority = 0,
): () => void {
  host.policy?.service?.(key, inst.manifest);
  const binding: ProviderBinding = { pluginId: inst.manifest.id, value, seq: host.services.nextFactSeq(), ts: Date.now(), priority };
  host.services.declareBinding(key, binding);
  if (!inst.provides.includes(key)) inst.provides.push(key);
  if (inst.state === 'started') host.services.publish(key, binding);
  else host.bus.emit(EventBus.event('service.declared', { key, pluginId: inst.manifest.id, priority }));
  const inverse = () => host.services.withdraw(key, inst);
  const remove = scope.add(inverse);
  return () => {
    remove();
    inverse();
  };
}
function injectService(
  host: ContextFactoryHost,
  inst: PluginInstance,
  scope: EffectScope,
  key: string,
  onChange?: (v: unknown | undefined) => void,
) {
  if (onChange && host.policy?.subscribe) scope.add(host.policy.subscribe(key, onChange));
  inst.depHooks.push(() => `service:${key}@${host.services.serviceSeq(key) ?? 'none'}`);
  const off = onChange ? host.services.subscribeDependent(key, onChange) : () => {};
  scope.add(off);
  return {
    value: host.services.traceServiceGet(key, inst.manifest.id, host.ctxBase.trace)?.value ?? host.policy?.resolve?.(key),
    stop: off,
  };
}
function onCapabilitiesWatch(
  host: ContextFactoryHost,
  inst: PluginInstance,
  scope: EffectScope,
  kind: Capability['kind'],
  cb: () => void,
): () => void {
  if (host.policy?.subscribeCapabilities) {
    const off = host.policy.subscribeCapabilities(kind, cb);
    scope.add(off);
    return off;
  }
  inst.depHooks.push(() => `caps:${kind}@${host.services.capabilityVersion(kind)}`);
  const off = host.services.subscribeCapability(kind, cb);
  scope.add(off);
  return off;
}
function watchConfigDep(
  host: ContextFactoryHost,
  inst: PluginInstance,
  scope: EffectScope,
  key: string,
  cb: (value: unknown) => void,
): () => void {
  inst.depHooks.push(() => `cfg:${key}@${configSignature(host.ctxBase.config, inst, key)}`);
  const off = host.ctxBase.config.watch(key, (_k, v) => {
    host.services.bumpFact();
    cb(v);
  });
  scope.add(off);
  return off;
}
function watchEnvDep(
  host: ContextFactoryHost,
  inst: PluginInstance,
  scope: EffectScope,
  name: string,
  cb?: (value: string | undefined) => void,
): () => void {
  host.services.ensureEnvKey(name);
  inst.depHooks.push(() => `env:${name}@${host.services.envVersion(name)}`);
  const off = cb ? host.services.subscribeEnv(name, cb) : () => {};
  scope.add(off);
  return off;
}
function makePluginBus(bus: EventBus): PluginBus {
  return {
    emit: (e) => bus.emit(e),
    emitAsync: (e) => bus.emitAsync(e),
    serial: (e) => bus.serial(e),
    bail: (e) => bus.bail(e),
    parallel: (e) => bus.parallel(e),
    waterfall: (type, ...args) => (bus as unknown as { waterfall(t: string, ...a: unknown[]): Promise<any> }).waterfall(type, ...args),
  };
}
function makeLogger(pluginId: string): PluginContext['logger'] {
  return {
    info: (msg, meta) => console.log(`[${pluginId}] ${msg}`, meta ?? ''),
    warn: (msg, meta) => console.warn(`[${pluginId}] ${msg}`, meta ?? ''),
    error: (msg, meta) => console.error(`[${pluginId}] ${msg}`, meta ?? ''),
    debug: (msg, meta) => {
      if (process.env.DEBUG) console.debug(`[${pluginId}] ${msg}`, meta ?? '');
    },
  };
}
/** 构建插件上下文：一切副作用（register/on/provide/watchConfig）自动入 EffectScope。 */
export function buildPluginContext(host: ContextFactoryHost, inst: PluginInstance): PluginContext {
  const scope = inst.scope;
  const dataDir = host.ctxBase.kernel.paths.data;
  return {
    pluginId: inst.manifest.id,
    kernel: host.ctxBase.kernel,
    paths: host.ctxBase.kernel.paths,
    bus: makePluginBus(host.bus),
    storage: makePluginStorage(dataDir, inst),
    secrets: host.ctxBase.secrets,
    outbound: makePluginOutbound(dataDir, host.bus, inst),
    config: makeConfigFacade(host, inst),
    get trace() {
      return host.services.resolveView('service:trace', host.ctxBase.trace);
    },
    get cache() {
      return host.services.resolveView('service:cache', host.ctxBase.cache);
    },
    register: (cap) => registerCapability(host, inst, scope, cap),
    on: (event: string, listener: EventListener, priority?: number) => {
      const off = host.bus.on(event, listener, priority);
      const remove = scope.add(off);
      return () => {
        remove();
        off();
      };
    },
    provide: (key, value, priority = 0) => provideService(host, inst, scope, key, value, priority),
    inject: (key, onChange) => injectService(host, inst, scope, key, onChange),
    onCapabilities: (kind, cb) => onCapabilitiesWatch(host, inst, scope, kind, cb),
    watchConfig: (key, cb) => watchConfigDep(host, inst, scope, key, cb),
    watchEnv: (name, cb) => watchEnvDep(host, inst, scope, name, cb),
    configWith: (overrides) => configWithLayer(inst, scope, overrides),
    effect: (fn, makeInverse) => scope.effect(fn, makeInverse),
    resources: makeResources(scope, inst.manifest.id),
    logger: makeLogger(inst.manifest.id),
  };
}
