/** 服务共效应注册表（反应性依赖 + 优先级接管 + 能力/env 订阅版本）。纯跨插件机制，无具体业务。 */
import { EventBus } from './bus';
import type { Capability, TraceLike } from './types';
import type { PluginInstance, ProviderBinding } from './plugin-loader-types';

/** 内核内置实现的服务提供者标识：内核本体也是最低优先级提供者，无特例分支。 */
export const KERNEL_PROVIDER_ID = 'kernel';
const serviceTraceSeqRef = { value: 0 };
const serviceTracePrefix = `service-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
interface ServiceRegistryDeps {
  bus: EventBus;
  ctxBase: {
    trace: TraceLike;
    config: { get<T>(key: string, def?: T): T };
  };
  policy?: {
    changed?(kind: Capability['kind']): void;
  };
}
export class ServiceRegistry {
  private providers = new Map<string, ProviderBinding>();
  private bindings = new Map<string, Map<string, ProviderBinding>>();
  private dependents = new Map<string, Set<(v: unknown | undefined) => void>>();
  private capSubs = new Map<string, Set<() => void>>();
  private capVersions = new Map<Capability['kind'], number>();
  private envVersions = new Map<string, number>();
  private envSubs = new Map<string, Set<(v: string | undefined) => void>>();
  private tracedEdges = new Set<string>();
  private factVersion = 0;
  private factSeq = 0;
  constructor(private readonly deps: ServiceRegistryDeps) {}
  private get bus(): EventBus {
    return this.deps.bus;
  }
  /** 当前生效绑定（内部视图，仅供 ctx.trace / ctx.cache 与 ctx.provide 读取）。 */
  bindingFor(key: string): ProviderBinding | undefined {
    return this.providers.get(key);
  }
  publishBuiltin(key: string, value: unknown): void {
    const binding: ProviderBinding = { pluginId: KERNEL_PROVIDER_ID, value, seq: this.factSeq++, ts: Date.now(), priority: 0 };
    this.declareBinding(key, binding);
    this.publish(key, binding);
  }
  arbitrate(key: string): ProviderBinding | undefined {
    let best: ProviderBinding | undefined;
    for (const b of this.bindings.get(key)?.values() ?? []) {
      if (!b.published) continue;
      if (!best || b.priority > best.priority || (b.priority === best.priority && b.seq < best.seq)) best = b;
    }
    return best;
  }
  syncWinner(key: string): boolean {
    const prev = this.providers.get(key);
    const next = this.arbitrate(key);
    if (!prev && !next) return false;
    if (prev && next && prev === next) return false; // 同一绑定对象仍在生效：无变化
    if (next) this.providers.set(key, next);
    else this.providers.delete(key);
    return true;
  }
  publish(key: string, binding: ProviderBinding): void {
    const prev = this.providers.get(key); // 发布【前】的生效者，用于判定事件语义
    binding.published = true; // 已进入仲裁：此后不再被当作「新声明」
    const changed = this.syncWinner(key);
    if (!changed) {
      // 发布成功但未夺魁（本键已有更高优先级的活动提供者）：只是并存候选，不惊动依赖方
      this.bus.emit(EventBus.event('service.declared', { key, pluginId: binding.pluginId, priority: binding.priority }));
      return;
    }
    this.bumpFact(); // 服务绑定变化 = 依赖事实变化（智能重载依据）
    const winner = this.providers.get(key);
    // 事件语义按「生效者是否换人」判定，而不是「发布者是否夺魁」：
    //  - 此前无人生效 → provided（首次激活）
    //  - 此前有别人生效 → overridden（接管，含从「休眠候选」上线接管活动绑定的情形）
    const type = prev && prev !== winner ? 'service.overridden' : 'service.provided';
    this.bus.emit(
      EventBus.event(type, {
        key,
        pluginId: winner?.pluginId ?? binding.pluginId,
        priority: winner?.priority ?? binding.priority,
      }),
    );
    this.notifyDependents(key, winner?.value);
  }
  registerServiceCap(inst: PluginInstance, id: string, instance: unknown): void {
    const key = `service:${id}`;
    const binding: ProviderBinding = { pluginId: inst.manifest.id, value: instance, seq: this.factSeq++, ts: Date.now(), priority: 0 };
    this.declareBinding(key, binding);
    if (!inst.provides.includes(key)) inst.provides.push(key);
    this.publish(key, binding);
  }
  publishPendingFor(inst: PluginInstance): void {
    const id = inst.manifest.id;
    for (const key of inst.provides) {
      for (const [owner, b] of this.bindings.get(key) ?? []) {
        if (owner === id && !b.published) this.publish(key, b);
      }
    }
  }
  declareBinding(key: string, binding: ProviderBinding): void {
    let byPlugin = this.bindings.get(key);
    if (!byPlugin) {
      byPlugin = new Map();
      this.bindings.set(key, byPlugin);
    }
    byPlugin.set(binding.pluginId, binding);
  }
  withdraw(key: string, inst: PluginInstance): void {
    const byPlugin = this.bindings.get(key);
    if (!byPlugin?.delete(inst.manifest.id)) return;
    if (!byPlugin.size) this.bindings.delete(key);
    const changed = this.syncWinner(key);
    if (!changed) return;
    this.bumpFact();
    const winner = this.providers.get(key);
    this.bus.emit(
      EventBus.event(winner ? 'service.provided' : 'service.withdrawn', { key, pluginId: winner?.pluginId ?? inst.manifest.id }),
    );
    this.notifyDependents(key, winner?.value);
  }
  bindingCandidates(key: string): { pluginId: string; priority: number; active: boolean; published: boolean; seq: number; ts: number }[] {
    const winner = this.providers.get(key);
    return [...(this.bindings.get(key)?.values() ?? [])]
      .sort((a, b) => b.priority - a.priority || a.seq - b.seq)
      .map((b) => ({ pluginId: b.pluginId, priority: b.priority, active: b === winner, published: !!b.published, seq: b.seq, ts: b.ts }));
  }
  serviceKeys(): string[] {
    return [...this.bindings.keys()];
  }
  notifyDependents(key: string, value: unknown | undefined): void {
    const subs = this.dependents.get(key);
    if (!subs) return;
    for (const cb of [...subs]) {
      try {
        cb(value);
      } catch (err) {
        console.warn(`[loader] 依赖方通知失败 (${key}):`, err instanceof Error ? err.message : String(err));
      }
    }
  }
  notifyCapSet(kind: Capability['kind']): void {
    this.deps.policy?.changed?.(kind);
    this.bumpFact(); // 能力集变化 = 依赖事实变化（依赖该 kind 的插件需重载）
    this.capVersions.set(kind, (this.capVersions.get(kind) ?? 0) + 1); // per-kind 版本：签名精确定位
    const subs = this.capSubs.get(kind);
    if (!subs) return;
    for (const cb of [...subs]) {
      try {
        cb();
      } catch (err) {
        console.warn(`[loader] 能力集通知失败 (${kind}):`, err instanceof Error ? err.message : String(err));
      }
    }
  }
  resolveService(key: string, consumer?: string): unknown | undefined {
    return this.traceServiceGet(key, consumer ?? 'external', this.deps.ctxBase.trace)?.value;
  }
  resolveView<T>(key: string, fallback: T): T {
    const binding = this.providers.get(key);
    return binding ? (binding.value as T) : fallback;
  }
  resolveTraced(key: string, consumer?: string): { provider: string; value: unknown } | undefined {
    const binding = this.traceServiceGet(key, consumer ?? 'external', this.deps.ctxBase.trace);
    return binding ? { provider: binding.pluginId, value: binding.value } : undefined;
  }
  traceServiceGet(
    key: string,
    consumer: string,
    trace?: TraceLike,
  ): { pluginId: string; value: unknown; seq: number; ts: number } | undefined {
    const binding = this.providers.get(key);
    if (!binding) return undefined;
    const mode = this.deps.ctxBase.config.get<string>('trace.serviceCall', 'takeover');
    let traced = false;
    if (mode === 'always') {
      traced = true;
    } else if (mode !== 'off' && binding.pluginId !== KERNEL_PROVIDER_ID) {
      // 依赖边去重：同一条边只在上首次解析时留痕（提供者换人即视为新边）
      const edge = `${key}|${binding.pluginId}|${consumer}`;
      if (!this.tracedEdges.has(edge)) {
        this.tracedEdges.add(edge);
        traced = true;
      }
    }
    if (traced && trace?.startStep) {
      // service_call 发生在插件/服务解析边界，通常不属于某个用户 run；
      // 仍必须拥有可查询、可通过 schema 校验的独立 traceId，不能写空字符串。
      // 服务解析事件本身可能在 always 调试模式下重复产生；使用模块级单调序列
      // 保证每个 service_call 都有独立 traceId，且进程前缀避免多进程碰撞。
      const step = trace.startStep({
        traceId: `${serviceTracePrefix}-${++serviceTraceSeqRef.value}`,
        pluginId: binding.pluginId,
        turn: 0,
        type: 'service_call',
        name: key,
      });
      step.finish({ outputSummary: `${consumer} → ${binding.pluginId} (${key})` });
    }
    return binding;
  }
  getDependencyVersion(): number {
    return this.factVersion;
  }
  bumpEnv(names?: string[]): void {
    const keys = names?.length ? names : [...this.envVersions.keys()];
    if (!keys.length) return;
    for (const name of keys) {
      this.envVersions.set(name, (this.envVersions.get(name) ?? 0) + 1);
    }
    // 订阅者即时通知（无需等 reload：惰性读 env 的插件直接拿到新值）
    for (const name of keys) {
      const subs = this.envSubs.get(name);
      if (!subs) continue;
      for (const cb of [...subs]) {
        try {
          cb(process.env[name]);
        } catch (err) {
          console.warn(`[loader] env 订阅通知失败 (${name}):`, err instanceof Error ? err.message : String(err));
        }
      }
    }
    this.bumpFact(); // env 变化 = 依赖事实变化（reloadChanged 快速路径需要）
  }
  bumpFact(): number {
    // 事实变了，依赖边表随之失效：下一次解析重新留痕（接管/回退这类变化必须再次可见）
    this.tracedEdges.clear();
    return ++this.factVersion;
  }
  /** 服务绑定 seq（ctx.inject 签名分量用）。 */
  getFactVersion(): number {
    return this.factVersion;
  }
  nextFactSeq(): number {
    return this.factSeq++;
  }
  serviceSeq(key: string): number | undefined {
    return this.providers.get(key)?.seq;
  }
  subscribeDependent(key: string, cb: (v: unknown | undefined) => void): () => void {
    let set = this.dependents.get(key);
    if (!set) {
      set = new Set();
      this.dependents.set(key, set);
    }
    set.add(cb);
    return () => {
      const s = this.dependents.get(key);
      if (!s) return;
      s.delete(cb);
      if (s.size === 0) this.dependents.delete(key);
    };
  }
  subscribeCapability(kind: Capability['kind'], cb: () => void): () => void {
    let set = this.capSubs.get(kind);
    if (!set) {
      set = new Set();
      this.capSubs.set(kind, set);
    }
    set.add(cb);
    return () => {
      const s = this.capSubs.get(kind);
      if (!s) return;
      s.delete(cb);
      if (s.size === 0) this.capSubs.delete(kind);
    };
  }
  capabilityVersion(kind: Capability['kind']): number {
    return this.capVersions.get(kind) ?? 0;
  }
  ensureEnvKey(name: string): void {
    if (!this.envVersions.has(name)) this.envVersions.set(name, 0);
  }
  envVersion(name: string): number {
    return this.envVersions.get(name) ?? 0;
  }
  subscribeEnv(name: string, cb: (v: string | undefined) => void): () => void {
    let set = this.envSubs.get(name);
    if (!set) {
      set = new Set();
      this.envSubs.set(name, set);
    }
    set.add(cb);
    return () => {
      const s = this.envSubs.get(name);
      if (!s) return;
      s.delete(cb);
      if (s.size === 0) this.envSubs.delete(name);
    };
  }
}
