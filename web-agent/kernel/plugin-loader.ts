/** kernel/plugin-loader.ts —— 插件加载与热管理编排（时空可组合性 v2：薄编排壳，机制拆至同目录四个内部模块）。 */
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { EventBus } from './bus';
import { EffectScope } from './scope';
import { dirDigest, materialize, pruneSnapshots, SNAPSHOT_SUFFIX, type Snapshot } from './plugin-snapshot';
import { validatePluginManifest } from './plugin-manifest';
import { validateAgainstSchema } from './validate';
import type { Capability, NavDef, Plugin, PluginContext, PluginDiagnostic, PluginManifest, ToolDef } from './types';
import { buildPluginContext, type PluginLoaderContextBase } from './plugin-context-factory';
import {
  collectPluginProjections,
  collectToolCatalog,
  type PluginInstance,
  type ToolCatalogEntry,
  makePluginInstance,
} from './plugin-loader-types';
import { ServiceRegistry } from './plugin-service-registry';
import {
  applyPluginCleanup,
  assertReloadPermissionAllowed,
  createPluginWatcher,
  createProcessPluginHost,
  preflightPluginManifest,
  keepActiveManifest,
  type PluginWatcherController,
  runReloadRollback,
  topoSortPlugins,
} from './plugin-registration';
const DEFAULT_LIFECYCLE_TIMEOUT_MS = 30_000;
const CONFIG_RELOAD_DEBOUNCE_MS = 400;
const DEFAULT_CB_THRESHOLD = 3;
const DEFAULT_CB_RESET_MS = 60_000;
export {
  PLUGIN_API_VERSION,
  LEGACY_PLUGIN_API_VERSION,
  validatePluginManifest,
  capabilityDiscoveryOf,
  validateRuntimePermissions,
} from './plugin-manifest';
export { KERNEL_PROVIDER_ID } from './plugin-service-registry';
export { resolveToolConflicts, suggestFix, type ToolCatalogEntry } from './plugin-loader-types';
/**
 * 带超时的 Promise 执行（B15）：竞速定时器必须随胜负立即 clearTimeout 并 unref，
 * 避免插件赢下竞速后仍残留 ref'd 定时器钉住事件循环导致进程退不掉。
 */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  if (ms <= 0) return p;
  let timer: NodeJS.Timeout | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`[plugin] ${label} 超时（${ms}ms）——插件可能挂起`)), ms);
    // 双保险：即使清除时机被绕过（例如调用方不再等待），也不钉住事件循环
    timer.unref?.();
  });
  return Promise.race([p, guard]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}
export class PluginLoader {
  private readonly services: ServiceRegistry;
  private readonly hotWatcher: PluginWatcherController;
  private contextHost() {
    return {
      bus: this.bus,
      ctxBase: this.ctxBase,
      policy: this.policy,
      toolCallWindows: this.toolCallWindows,
      activeToolCalls: this.activeToolCalls,
      services: this.services,
    };
  }
  private registry = new Map<string, PluginInstance>();
  private readonly snapRoot = process.env.MAHARNESS_SNAPSHOT_DIR ?? join(tmpdir(), 'maharness', 'plugin-snapshots');
  private diagnosticLog: PluginDiagnostic[] = [];
  /** 单插件工具调用滑动窗口与并发计数：运行时资源治理，不进入插件可见状态。 */
  private toolCallWindows = new Map<string, number[]>();
  private activeToolCalls = new Map<string, number>();
  /** 上次执行签名比对时的依赖事实版本：reloadChanged 的快速路径据此判断
   *  「自上次比对以来是否有任何可能改变签名的事实变化」，避免每次配置写入/轮询
   *  都对全部 started 插件重算 depHooks 分量。 */
  private lastFactVersion = -1;
  /** B6：全局配置变更慢路径定时器——config.set 任意键都触发依赖驱动重载（防抖），
   *  智能重载保证只动声明了相关 watchConfig 的插件（签名不变者零抖动） */
  private configReloadTimer?: NodeJS.Timeout;
  /** config.changed 监听退订句柄（dispose 时清理，防 loader 销毁后监听器泄漏） */
  private offConfigWatch?: () => void;
  constructor(
    private bus: EventBus,
    private ctxBase: PluginLoaderContextBase,
    private coreDir: string,
    private userDir: string,
    private policy?: {
      capability?(cap: Capability, manifest: PluginManifest): void;
      service?(key: string, manifest: PluginManifest): void;
      resolve?(key: string): unknown;
      subscribe?(key: string, callback: (value: unknown) => void): () => void;
      subscribeCapabilities?(kind: Capability['kind'], callback: () => void): () => void;
      changed?(kind: Capability['kind']): void;
    },
  ) {
    this.services = new ServiceRegistry({ bus: this.bus, ctxBase: this.ctxBase, policy: this.policy });
    // 内核内置子系统作为【同权优先级的默认提供者】进入仲裁体系：
    // 内核不再是「不可替换的原语」，而是一个可被接管（provide 同键 + 更高 priority）
    // 的默认实现。Kernel 的 cache/trace/budget 访问器统一从解析层取——
    // 因此「换实现」不需要改任何调用点，也不需要内核知道谁接管了它。
    this.services.publishBuiltin('service:cache', ctxBase.cache);
    this.services.publishBuiltin('service:trace', ctxBase.trace);
    this.services.publishBuiltin('service:budget', ctxBase.budget);
    // B6：任何配置变更（config.set → config.changed）→ 防抖后依赖驱动重载。
    // 与 watchConfig 的「插件自处理」互补：这里保证「声明了配置依赖的插件」在配置
    // 变化后自动 reload（重跑 onLoad 拿到新值），无需任何插件或调用方显式触发。
    this.ensureConfigWatch();
    this.hotWatcher = createPluginWatcher({
      dataDir: this.ctxBase.paths.data,
      userDir: this.userDir,
      registry: this.registry,
      bus: this.bus,
      register: (dir) => this.register(dir),
      start: (inst) => this.start(inst),
      stop: (inst) => this.stop(inst),
      reload: (id, start) => this.reload(id, start),
      cleanSnaps: (dir, keep) => this.cleanSnaps(dir, keep),
      onRescanStart: () => {
        this.diagnosticLog = [];
      },
    });
  }
  /** 挂载全局配置监听（幂等）：dispose 退订后，重启需重新挂上。 */
  private ensureConfigWatch(): void {
    if (this.offConfigWatch) return;
    this.offConfigWatch = this.ctxBase.config.watch('*', () => {
      // 任意配置键变化都算「依赖事实变化」：否则 reloadChanged 的快速路径会漏掉
      // 那些没有插件显式 watchConfig、但确实影响了签名分量（cfg:key@value）的变更。
      this.bumpFact();
      if (this.configReloadTimer) clearTimeout(this.configReloadTimer);
      this.configReloadTimer = setTimeout(() => {
        this.configReloadTimer = undefined;
        void this.reloadChanged().catch(() => undefined);
      }, CONFIG_RELOAD_DEBOUNCE_MS);
    });
  }
  /** 扫描并加载全部插件（core 在前，用户插件在后，确保依赖顺序）， */
  async loadAll(): Promise<void> {
    this.diagnosticLog = [];
    this.ensureConfigWatch();
    await this.scanDir(this.coreDir);
    await this.scanDir(this.userDir);
    for (const inst of topoSortPlugins([...this.registry.values()])) {
      if (inst.state !== 'started') {
        if (inst.manifest.enabled === false || inst.manifest.lazy || inst.userDisabled) continue;
        // 单插件启动失败不阻断其余（依赖缺失/onStart 抛错只影响自身）
        try {
          if (inst.state === 'stopped' && inst.plugin) await this.runLoad(inst); // 重启：能力已随作用域回收
          await this.start(inst);
        } catch (err) {
          console.error(`[plugin] 启动失败 ${inst.manifest.id}:`, err instanceof Error ? err.message : String(err));
        }
      }
    }
    this.primeSignatures(); // v3：为已启动插件建立依赖签名快照（智能重载的比对基准）
    const legacySnap = join(this.ctxBase.paths.data, 'plugin-snapshots');
    for (const name of resolve(legacySnap) !== resolve(this.snapRoot) && existsSync(legacySnap) ? readdirSync(legacySnap) : []) {
      if (name.includes('@')) rmSync(join(legacySnap, name), { recursive: true, force: true });
    }
    for (const name of process.env.MAHARNESS_SNAPSHOT_DIR && existsSync(this.snapRoot) ? readdirSync(this.snapRoot) : []) {
      const orphan = name.includes('@') && !this.registry.has(name.split('@')[0] ?? '');
      if (orphan) rmSync(join(this.snapRoot, name), { recursive: true, force: true });
    }
  }
  private cleanSnaps(dir: string, keep: string[]): void {
    if (process.env.MAHARNESS_SNAPSHOT_DIR) pruneSnapshots(dir, keep, this.snapRoot);
    else pruneSnapshots(dir, keep, dirname(dir)); // 共享 CAS 池不按单实例 keep 删其它 hash，仅清源同级旧残留
  }
  /** 扫描单个插件目录（dir 下每个子目录 = 一个插件） */
  private async scanDir(root: string): Promise<void> {
    if (!existsSync(root)) return;
    const entries = await readdir(root, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (SNAPSHOT_SUFFIX.test(e.name)) {
        this.pruneOrphanSnapshot(root, e.name);
        continue;
      }
      const dir = join(root, e.name);
      const manifestPath = join(dir, 'plugin.json');
      if (!existsSync(manifestPath)) continue;
      await this.register(dir);
    }
  }
  /** 孤儿快照：插件目录已不在，其内容快照失去归属（扫描时顺带回收，避免磁盘累积） */
  private pruneOrphanSnapshot(root: string, snapName: string): void {
    const owner = snapName.replace(SNAPSHOT_SUFFIX, '');
    if (!existsSync(join(root, owner))) rmSync(join(root, snapName), { recursive: true, force: true });
  }
  /** 注册（解析清单、依赖检查、动态加载入口、onLoad）。已注册则返回现有实例。
   *  失败（import 失败/依赖缺失/清单损坏）时从 registry 移除残骸——不留 state='registered'
   *  空壳被 loadAll 误启动，也不留半初始化实例污染依赖检查。 */
  async register(dir: string): Promise<PluginInstance | undefined> {
    let id = '';
    let inst: PluginInstance | undefined;
    try {
      const manifest = preflightPluginManifest(dir, this.ctxBase.paths.root, this.userDir, this.ctxBase.config);
      id = manifest.id;
      const existing = this.registry.get(manifest.id);
      if (existing) {
        if (existing.dir !== dir) {
          const message = `插件 id 冲突："${manifest.id}" 已由 ${existing.dir} 注册，忽略 ${dir}（core 与 plugins/ 不允许同 id）`;
          console.warn(`[plugin] ${message}`);
          this.diagnosticLog.push({
            id: manifest.id,
            kind: 'conflict',
            message,
            suggestion: '请修改冲突插件 plugin.json 的 id 为唯一值后重载。',
          });
        }
        return existing;
      }
      id = manifest.id;
      const snap = this.snapshotOf(dir);
      // 回收该插件的历史快照，只留当前内容对应的那一份（缺陷 B14）：
      // 旧实现只在 reload 提交/回滚与卸载时剪枝，进程被中断/回滚失败/换分支留下的
      // 「内容已过期但目录还在」的脏副本会长期驻盘，并被工具链（测试 glob、人工阅读）误当源码。
      this.cleanSnaps(dir, [snap.dir]);
      inst = {
        manifest,
        dir,
        loadDir: snap.dir,
        loadHash: snap.hash,
        state: 'registered',
        caps: [],
        scope: new EffectScope(),
        provides: [],
        depHooks: [],
        depSignature: '',
        configOverrides: [],
        circuitBreaker: { failures: 0, openedAt: 0 },
      };
      this.registry.set(id, inst);
      this.bus.emit(
        EventBus.event('plugin.registered', {
          id: manifest.id,
          name: manifest.name,
          version: manifest.version,
          provides: manifest.provides,
        }),
      );
      // 依赖检查全部后置（v3.4）：注册阶段只解析清单与加载入口——同批次扫描顺序
      // 无保证（readdir 平台相关），requires 指向稍后扫描的插件在本阶段必然未注册，
      // 在此判失败会误删合法插件；"依赖必须存在且已加载"的硬校验统一放在
      // startInternal（启动前置），单个依赖失败只影响该插件自身（loadAll 不阻断）。
      // 动态加载入口（从内容快照目录加载：目录内容变即换基址，整张模块图按内容重建）
      if (manifest.execution?.mode === 'process') {
        const processHost = createProcessPluginHost({
          manifest,
          loadDir: inst.loadDir,
          storageDir: this.storageDir(manifest.id),
          configSection: this.ctxBase.config.section(manifest.id),
          sandboxRoot: this.ctxBase.config.get<string>('sandboxRoot', this.ctxBase.kernel.paths.root),
          bus: this.bus,
        });
        inst.processHost = processHost;
        inst.plugin = processHost.facade();
      } else {
        const mod = await import(this.entryUrl(inst.loadDir, manifest.entry, inst.loadHash));
        inst.plugin = (mod.default ?? mod) as Plugin;
      }
      await this.runLoad(inst);
      return inst;
    } catch (err) {
      // 残骸清理：仅移除本目录注册进去的实例（并发场景下不误删他人）
      if (id && this.registry.get(id)?.dir === dir) this.registry.delete(id);
      // 副作用回收：onLoad 已执行的 ctx.on/register/provide 等逆元全部清除——
      // 否则加载失败的插件会残留事件订阅、能力与服务绑定（旧实现只删 registry）
      if (inst) {
        try {
          await inst.processHost?.dispose();
        } catch {
          /* 忽略子进程终止失败 */
        }
        try {
          await inst.scope.dispose();
        } catch {
          /* 忽略 */
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[plugin] 加载失败 ${basename(dir)}: ${msg}`);
      this.diagnosticLog.push({
        id: id || basename(dir),
        kind: 'load',
        message: msg,
        suggestion: '更新插件 v2 清单与工具契约后重新加载。',
      });
      this.bus.emit(EventBus.event('plugin.error', { dir: basename(dir), error: msg }));
      return undefined;
    }
  }
  /** 插件目录的内容快照（见 plugin-snapshot）：目录内容变 → 换加载目录 → 整张模块图 */
  private snapshotOf(dir: string): Snapshot {
    const hash = dirDigest(dir);
    if (!hash) return { dir, hash: 'no-source', skipped: true };
    const snap = materialize(dir, hash, this.snapRoot);
    if (snap.skipped) console.warn(`[plugin] ${basename(dir)} 体积超过快照上限，本次仅入口级热重载：${dir}`);
    return snap;
  }
  /** 入口 URL：版本取快照的内容聚合哈希——目录内容不变 → URL 不变 → 命中 Node ESM 模块缓存， */
  private entryUrl(loadDir: string, entry: string, version: string, forceFresh = false): string {
    return `${pathToFileURL(join(loadDir, entry)).href}?v=${version}${forceFresh ? `&r=${this.services.getFactVersion()}` : ''}`;
  }
  /** 执行 onLoad（副作用全部进入实例的 EffectScope——卸载即自动恢复）。 */
  private async runLoad(inst: PluginInstance): Promise<void> {
    const schema = inst.manifest.config;
    if (schema && typeof schema === 'object') {
      const issues = validateAgainstSchema(this.ctxBase.config.section(inst.manifest.id), schema);
      if (issues.length) {
        throw new Error(`插件 ${inst.manifest.id} 配置校验失败:\n` + issues.map((i) => `  - ${i}`).join('\n'));
      }
    }
    const ctx = this.buildContext(inst);
    const lifecycleTimeout = inst.manifest.limits?.lifecycleTimeoutMs ?? DEFAULT_LIFECYCLE_TIMEOUT_MS;
    await withTimeout(Promise.resolve(inst.plugin?.onLoad?.(ctx)), lifecycleTimeout, `${inst.manifest.id}.onLoad`);
    inst.state = 'loaded';
    this.bus.emit(
      EventBus.event('plugin.loaded', { id: inst.manifest.id, caps: inst.caps.map((c) => c.kind), provides: [...inst.provides] }),
    );
  }
  /** 插件私有存储目录：<data>/plugins/<id> */
  private storageDir(pluginId: string): string {
    return join(this.ctxBase.paths.data, 'plugins', pluginId);
  }
  /** 构建插件上下文：一切副作用（register/on/provide/watchConfig）自动入 scope */
  private buildContext(inst: PluginInstance): PluginContext {
    return buildPluginContext(this.contextHost(), inst);
  }
  /** 服务键下全部候选绑定（可观测：谁在提供、谁被接管、各自优先级） */
  bindingCandidates(key: string): { pluginId: string; priority: number; active: boolean; published: boolean; seq: number; ts: number }[] {
    return this.services.bindingCandidates(key);
  }
  /** 当前全部服务键（服务注册表投影，供管理面/调试列出「已提供的服务」） */
  serviceKeys(): string[] {
    return this.services.serviceKeys();
  }
  /** 内核/服务端向插件外消费方暴露的同步解析（如 server 层取 chat 服务）——自动埋服务调用追踪 */
  resolveService(key: string, consumer?: string): unknown | undefined {
    return this.services.resolveService(key, consumer);
  }
  /** 服务解析的可观测形式：保留提供者身份，供调试/管理面使用。 */
  resolveTraced(key: string, consumer?: string): { provider: string; value: unknown } | undefined {
    return this.services.resolveTraced(key, consumer);
  }
  /** 依赖事实版本号（v3 智能重载：外部可读取，如 server 层判断是否需重载） */
  getDependencyVersion(): number {
    return this.services.getDependencyVersion();
  }
  /** 环境变量变更登记（v3.1，智能重载的 env 维度）： */
  bumpEnv(names?: string[]): void {
    this.services.bumpEnv(names);
  }
  /** 递增依赖事实版本：任何可能改变插件运行观察面的事实变化（服务绑定/能力集/配置）
   *  都应调用，供 reloadChanged 做签名比对。返回新版本号。 */
  private bumpFact(): number {
    return this.services.bumpFact();
  }
  // ---------- 生命周期（per-id 串行队列：真排队，替代 check-then-act 惯性） ----------
  /** per-id 生命周期队列：队列挂在 loader 上、以插件 id 为键，与实例对象解耦。
   *  reload 提交替换实例后，后续操作仍串到同一队列——registry 替换不再断链，
   *  消除「在途 reload 与后入队操作并发执行」的竞态。 */
  private chains = new Map<string, Promise<void>>();
  /** 排队一个生命周期操作到该插件 id 的队尾。
   *  run 的结果/错误返回给调用方；队尾挂 run.catch 吞错续链（队列不因单次失败断裂）。 */
  private enqueue(id: string, body: () => Promise<void>): Promise<void> {
    const tail = this.chains.get(id) ?? Promise.resolve();
    const run = tail.then(body);
    this.chains.set(
      id,
      run.catch(() => {}),
    );
    return run;
  }
  async start(inst: PluginInstance): Promise<void> {
    return this.enqueue(inst.manifest.id, () => this.startInternal(inst));
  }
  async stop(inst: PluginInstance): Promise<void> {
    return this.enqueue(inst.manifest.id, () => this.stopInternal(inst));
  }
  /** start 内部实现（不排队——已由 enqueue 保证串行，内部再排队会死锁）。 */
  private async startInternal(inst: PluginInstance): Promise<void> {
    if (inst.state === 'started') return;
    // 熔断器检查：连续失败达阈值后进入熔断态，跳过启动
    const cb = inst.circuitBreaker;
    const threshold = inst.manifest.limits?.circuitBreakerThreshold ?? DEFAULT_CB_THRESHOLD;
    const resetMs = inst.manifest.limits?.circuitBreakerResetMs ?? DEFAULT_CB_RESET_MS;
    if (threshold > 0 && cb.failures >= threshold) {
      const elapsed = Date.now() - cb.openedAt;
      if (elapsed < resetMs) {
        const remainSec = Math.ceil((resetMs - elapsed) / 1000);
        console.warn(`[plugin] ${inst.manifest.id} 熔断态：连续失败 ${cb.failures} 次，${remainSec}s 后重试`);
        inst.state = 'error';
        inst.error = `熔断态：连续失败 ${cb.failures} 次，${remainSec}s 后自动重试`;
        this.bus.emit(EventBus.event('plugin.error', { id: inst.manifest.id, error: inst.error, circuitBreaker: true }));
        return;
      }
      // 熔断冷却期已过：重置计数器，允许重试
      console.log(`[plugin] ${inst.manifest.id} 熔断冷却期已过，重置失败计数，允许重试`);
      cb.failures = 0;
      cb.openedAt = 0;
    }
    inst.state = 'loading';
    const lifecycleTimeout = inst.manifest.limits?.lifecycleTimeoutMs ?? DEFAULT_LIFECYCLE_TIMEOUT_MS;
    try {
      // 依赖硬校验（启动前置）：requires 的插件必须已加载（loaded/started）——
      // 注册期只校验存在性（跨扫描顺序合法），启动前确保依赖先于本插件就绪。
      // 拓扑排序已保证启动顺序；此校验兜底 enable/热重载等单插件路径。
      const missingDep = (inst.manifest.requires ?? []).find((dep) => {
        const d = this.registry.get(dep);
        return !d || d.state === 'registered' || d.state === 'error';
      });
      if (missingDep) {
        throw new Error(`缺少依赖插件: ${missingDep}（依赖未加载，无法启动）`);
      }
      // 超时保护：onStart 挂起超过阈值则强制失败（不取消原 Promise，但标记错误）
      await withTimeout(Promise.resolve(inst.plugin?.onStart?.(this.buildContext(inst))), lifecycleTimeout, `${inst.manifest.id}.onStart`);
      inst.state = 'started';
      // 启动成功：重置熔断器
      cb.failures = 0;
      cb.openedAt = 0;
      this.bus.emit(EventBus.event('plugin.started', { id: inst.manifest.id }));
      // 服务共效应发布：started 后插件提供的服务才对依赖方可见（绑定只在 ACTIVE 时有效）。
      // 注册期（onLoad）用 ctx.provide 登记的候选在此刻统一生效——声明与生效两阶段分离。
      this.services.publishPendingFor(inst);
      for (const cap of inst.caps) {
        if (cap.kind === 'service') this.services.registerServiceCap(inst, cap.service.id, cap.service.instance);
      }
      // 能力集反应性通知：started 后能力才对 capabilities() 可见——
      // 通知订阅者（如 chat 的 persona 集订阅），保证「启动即生效」而非等下次变化
      for (const kind of new Set(inst.caps.map((c) => c.kind))) this.services.notifyCapSet(kind);
    } catch (err) {
      // 失败回收：onLoad/onStart 已入 scope 的副作用（订阅/能力/服务绑定）一并清除——
      // stopInternal 对 error 态直接返回，不清理；不回收则 error 实例滞留监听器/服务，
      // 热重载/enable 重试后出现旧副作用与新实例叠加
      await inst.processHost?.dispose().catch(() => undefined);
      await inst.scope.dispose().catch(() => undefined);
      inst.scope = new EffectScope();
      inst.state = 'error';
      inst.error = err instanceof Error ? err.message : String(err);
      // 熔断器递增：记录失败
      cb.failures++;
      if (threshold > 0 && cb.failures >= threshold) {
        cb.openedAt = Date.now();
        console.warn(`[plugin] ${inst.manifest.id} 连续失败 ${cb.failures} 次，进入熔断态（${resetMs / 1000}s 后重试）`);
      }
      this.bus.emit(EventBus.event('plugin.error', { id: inst.manifest.id, error: inst.error }));
      throw err;
    }
  }
  /** stop 内部实现（不排队）：LIFO 回收插件全部副作用 */
  private async stopInternal(inst: PluginInstance): Promise<void> {
    if (inst.state !== 'started' && inst.state !== 'loaded') return;
    // L-Leave：先标记停供（依赖方看到停用后自行降级），再执行逆元
    inst.state = 'unloading';
    // 可逆效应：LIFO 回收插件全部副作用（能力/订阅/服务绑定/配置变更一并恢复）
    const tracked = inst.scope.size;
    const outbound = inst.outboundCount ?? 0;
    await inst.scope.dispose();
    if (tracked > 0 || outbound > 0) {
      this.bus.emit(EventBus.event('plugin.reverted', { id: inst.manifest.id, effects: tracked, outbound }));
    }
    // 旧式钩子保留：有手工清理的插件仍可在此补位（自动回收已覆盖大部分场景）
    try {
      await inst.plugin?.onStop?.(this.buildContext(inst));
    } catch {
      /* 忽略 */
    }
    try {
      await inst.plugin?.onUnload?.(this.buildContext(inst));
    } catch {
      /* 忽略 */
    }
    // 依赖声明清空（B3）：enable 重部署时 onLoad 会重新登记 depHooks——
    // 不清空则新旧两代依赖声明叠加，残留分量（如已撤回服务的 @none）造成签名漂移
    inst.depHooks = [];
    inst.forceFresh = undefined;
    inst.state = 'stopped';
    // 换新作用域：enable 重新部署时（onLoad 重跑）副作用进入新作用域，与已回收的旧作用域隔离
    inst.scope = new EffectScope();
    this.bus.emit(EventBus.event('plugin.stopped', { id: inst.manifest.id }));
  }
  /** 事务性热重载：旧实例效果全部回收（但旧模块保留在内存）→ 加载新版本 → 成功则提交； */
  async reload(id: string, start = true): Promise<void> {
    const inst = this.registry.get(id);
    if (!inst) throw new Error(`插件不存在: ${id}`);
    return this.enqueue(id, async () => {
      const cur = this.registry.get(id);
      if (!cur) return; // 等待期间已被卸载删除
      await this.reloadInternal(cur, start);
    });
  }
  /** reload 内部实现（不排队）。生命周期队列挂在 loader 上（per-id），
   *  提交替换实例不会使队列断链，后续操作与新实例自动串行。 */
  private async reloadInternal(inst: PluginInstance, start: boolean): Promise<void> {
    const { dir } = inst;
    const registryId = inst.manifest.id;
    const oldModule = inst.plugin; // 备份旧模块（事务回滚用；其依赖引用同样是旧版本）
    const oldManifest = inst.manifest;
    const oldLoadDir = inst.loadDir; // 旧快照目录：回滚期间保留，失败版本回收
    const forceFresh = !!inst.forceFresh; // 依赖签名变化触发的 reload：强制刷新模块记录
    inst.forceFresh = false; // 消费即复位（只刷一次）
    // 事务阶段 1：回收旧实例的全部效果（可逆恢复）——旧模块引用保留
    await this.stopInternal(inst);
    this.bus.emit(EventBus.event('plugin.unloaded', { id: registryId }));
    // 事务阶段 2：加载新版本（内容快照 + 独立作用域，暂不进入注册表）
    const snap = this.snapshotOf(dir);
    const fresh: PluginInstance = makePluginInstance({
      manifest: oldManifest,
      dir,
      loadDir: snap.dir,
      loadHash: snap.hash,
      depSignature: inst.depSignature,
      circuitBreaker: { ...inst.circuitBreaker },
    });
    try {
      // 重读 plugin.json：清单本身可能已变更（入口/依赖/启停声明）；解析失败走回滚
      try {
        fresh.manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf-8')) as PluginManifest;
      } catch {
        throw new Error('新版本 plugin.json 解析失败');
      }
      if (fresh.manifest.id !== registryId) {
        throw new Error(`新版本 plugin.json 的 id "${fresh.manifest.id}" 与已注册 id "${registryId}" 不一致（热重载不支持变更插件 id）`);
      }
      validatePluginManifest(fresh.manifest);
      assertReloadPermissionAllowed(oldManifest.permissions, fresh.manifest);
      const mod = await import(this.entryUrl(fresh.loadDir, fresh.manifest.entry, fresh.loadHash, forceFresh));
      fresh.plugin = (mod.default ?? mod) as Plugin;
      await this.runLoad(fresh);
      if (start && fresh.manifest.enabled !== false && !fresh.manifest.lazy) {
        await this.startInternal(fresh); // 失败会 rethrow（见 startInternal）
      }
      // 双保险：即使 start 失败未通过异常呈现（如未来内部实现变化），error 态也不提交
      if (fresh.state === 'error') throw new Error(fresh.error ?? '新版本启动失败');
      // 提交：替换注册表（旧实例已无副作用残留），回收历史快照（只留当前版本）
      this.registry.set(registryId, fresh);
      this.cleanSnaps(dir, [fresh.loadDir]);
      this.bus.emit(EventBus.event('plugin.reloaded', { id: registryId }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await runReloadRollback(
        {
          runLoad: (target) => this.runLoad(target),
          startInternal: (target) => this.startInternal(target),
          cleanSnaps: (baseDir, keep) => this.cleanSnaps(baseDir, keep),
          commit: (id, next) => {
            this.registry.set(id, next);
          },
          emit: (type, payload) => this.bus.emit(EventBus.event(type, payload)),
        },
        { registryId, inst, fresh, oldManifest, oldModule, oldLoadDir, start, reason: msg },
      );
    }
  }
  /** v3 依赖驱动智能重载（核心亮点，超越 Cordis）： */
  private recomputeSignature(inst: PluginInstance): string {
    // 收集 depHooks 当前分量；除依赖分量外，requires 插件的版本也算入（依赖升级 = 重载）
    const parts = inst.depHooks.map((hook) => {
      try {
        return hook();
      } catch {
        return '';
      }
    });
    for (const dep of inst.manifest.requires ?? []) {
      const depInst = this.registry.get(dep);
      parts.push(`req:${dep}@${depInst?.manifest.version ?? 'missing'}`);
    }
    return parts.sort().join('|');
  }
  /** v3：仅重载签名变化的插件（返回实际重载的 id 列表）。 */
  async reloadChanged(): Promise<string[]> {
    // 快速路径（兑现下方注释的承诺）：依赖事实版本未变 → 没有任何可能改变签名的
    // 事实发生变化，无需对全部 started 插件重算签名。前提是所有事实变化路径都调用
    // bumpFact——服务绑定（declare/publish/withdraw）、能力集（notifyCapSet）、
    // env（bumpEnv）、任意配置键（构造器里的 config.watch('*')）。
    if (this.services.getFactVersion() === this.lastFactVersion) return [];
    this.lastFactVersion = this.services.getFactVersion();
    const changed: string[] = [];
    let failed = false;
    for (const inst of [...this.registry.values()]) {
      // 跳过未进入运行态的（registered/enabled=false/lazy 未启动者无运行依赖）
      if (inst.state !== 'started') continue;
      const signature = this.recomputeSignature(inst);
      if (!inst.depSignature) {
        // 首次建立快照（新启用/reload 提交后的新实例）：只登记，不重载
        inst.depSignature = signature;
        continue;
      }
      if (signature === inst.depSignature) continue; // 依赖未变：保留实例，零抖动
      // 依赖签名变化（可能不含文件内容变化，如 env/config 变更）→ 强制刷新模块记录，
      // 否则入口 hash 不变 → import 命中 ESM 缓存 → onLoad/onStart 读到的还是旧值
      inst.forceFresh = true;
      try {
        const keepActive = keepActiveManifest(inst.dir, inst.manifest);
        await this.reload(inst.manifest.id, keepActive);
        // 提交成功才更新签名——reload 会以新实例替换 registry（新实例继承旧签名），
        // 必须对 registry 中的当前实例写新值；失败回滚时保持旧值，后续同类依赖
        // 变化仍能触发重载（旧实现先写后 reload，失败后签名已是新值导致重载失效）
        const cur = this.registry.get(inst.manifest.id);
        if (cur) cur.depSignature = signature;
        changed.push(inst.manifest.id);
      } catch (err) {
        failed = true;
        console.warn(`[plugin] 依赖驱动重载失败 ${inst.manifest.id}:`, err instanceof Error ? err.message : String(err));
      }
    }
    // 有失败（含事务回滚）：作废快速路径，让下次调用重新比对——失败插件的签名未被
    // 更新，必须保留重试机会（否则它会被"版本没变"永久跳过）。
    if (failed) this.lastFactVersion = -1;
    return changed;
  }
  /** v3：初始装载完成后为已启动插件建立依赖签名快照（供后续比对）。 */
  private primeSignatures(): void {
    for (const inst of this.registry.values()) {
      if (inst.state === 'started' && !inst.depSignature) {
        inst.depSignature = this.recomputeSignature(inst);
      }
    }
  }
  // ---------- 对外管理 API ----------
  /** 插件清单投影（不暴露 scope/plugin/chain 等内部结构——内核实现细节不是公共 API） */
  list(): {
    manifest: PluginManifest;
    state: string;
    error?: string;
    circuitBreaker?: { failures: number; openedAt: number };
    watched: boolean;
  }[] {
    return [...this.registry.values()].map((i) => ({
      manifest: i.manifest,
      state: i.state,
      error: i.error,
      circuitBreaker: i.circuitBreaker.failures > 0 ? i.circuitBreaker : undefined,
      // F5：只有用户插件目录受 watch() 递归监听（保存即热重载）；core/ 下的内置插件
      // 改动不会自动生效（需 reload/重启）。把这个事实投影出去，UI 才能如实标注，
      // 而不是给所有运行中插件一律打「热重载」标签。
      watched: i.dir.startsWith(this.userDir),
    }));
  }
  /** 本次扫描产生的用户可见诊断，供管理 API 展示。 */
  diagnostics(): PluginDiagnostic[] {
    return this.diagnosticLog.map((d) => ({ ...d }));
  }
  get(id: string): PluginInstance | undefined {
    return this.registry.get(id);
  }
  /** 按能力类型聚合查询（如全部 tool；仅活动插件）。
   *  确定性排序：插件 id 字典序 + 插件内注册序——enable/disable/reload 后数组顺序稳定，
   *  不破坏 L3 前缀（工具定义数组顺序抖动 = 前缀缓存全失效）。 */
  capabilities<T extends Capability['kind']>(kind: T): Extract<Capability, { kind: T }>[] {
    const out: Extract<Capability, { kind: T }>[] = [];
    for (const id of [...this.registry.keys()].sort()) {
      const inst = this.registry.get(id);
      if (!inst || inst.state !== 'started') continue;
      for (const cap of inst.caps) if (cap.kind === kind) out.push(cap as Extract<Capability, { kind: T }>);
    }
    return out;
  }
  /** 全量工具目录（含被遮蔽项）：供管理 API、诊断与冲突消解使用。 */
  toolCatalog(): ToolCatalogEntry[] {
    return collectToolCatalog(this.registry);
  }
  /** 进程型插件实时资源与生命周期指标（供运维监控面板采集）。 */
  processMetrics(): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const [id, inst] of this.registry.entries()) {
      if (inst.processHost) out.push({ pluginId: id, ...inst.processHost.processMetrics() });
    }
    return out;
  }
  /** 实际暴露给 Agent 的工具集：同名只保留一个，避免模型看到重复定义。 */
  tools(): ToolDef[] {
    return this.toolCatalog()
      .filter((entry) => !entry.shadowedBy)
      .map((entry) => entry.tool);
  }
  /** 插件 API 清单（含所属插件 id）：server 层按 /api/plugins/<id>/<mount> 动态分发 */
  apiRoutes(): { pluginId: string; mount: string; router: unknown }[] {
    return collectPluginProjections(this.registry).apiRoutes;
  }
  /** 前端页面贡献清单：插件在 plugin.json 声明 nav 即在前端拥有一个标签页。 */
  navContributions(): {
    pluginId: string;
    name: string;
    mount: string;
    nav: NavDef;
    /** module 模式的 UI 入口 URL（含内容哈希，UI 改动即时生效）；非 module 模式为 null */
    moduleUrl: string | null;
  }[] {
    return collectPluginProjections(this.registry).nav;
  }
  async enable(id: string): Promise<void> {
    const inst = this.registry.get(id);
    if (!inst) throw new Error(`插件不存在: ${id}`);
    return this.enqueue(id, async () => {
      const cur = this.registry.get(id);
      if (!cur) return; // 等待期间已被卸载删除
      await this.enableInternal(cur);
    });
  }
  /** enable 内部实现（不排队） */
  private async enableInternal(inst: PluginInstance): Promise<void> {
    // 停用=完全撤离（副作用已随 stop 全部回收）；重新启用=重新部署（onLoad 重跑重建能力）——
    // 与论文的 disabled 字段语义一致：置位卸载 fiber，清除重载。
    // registered（未加载）/ loaded（lazy 声明：onLoad 已执行但未启动）/ stopped（停用后）
    // 均可激活——dynamic capability loading：能力按需进入上下文
    if (inst.state !== 'registered' && inst.state !== 'loaded' && inst.state !== 'stopped') {
      throw new Error(`插件当前状态: ${inst.state}`);
    }
    inst.userDisabled = false;
    if (inst.state === 'stopped' && inst.plugin) {
      await this.runLoad(inst); // 重建全部能力（进入新作用域）
    }
    await this.startInternal(inst);
  }
  async disable(id: string): Promise<void> {
    const inst = this.registry.get(id);
    if (!inst) throw new Error(`插件不存在: ${id}`);
    // essential 插件：允许 disable（进入降级模式），但记录警告
    if (inst.manifest.essential) {
      console.warn(`[plugin] ${id} 是核心必要插件（essential=true），disable 后进入降级模式（服务返回 503）`);
    }
    return this.enqueue(id, async () => {
      const cur = this.registry.get(id);
      if (!cur) return; // 等待期间已被卸载删除
      cur.userDisabled = true;
      await this.stopInternal(cur);
    });
  }
  /** 卸载插件：停止 → 回收副作用 → 删除插件目录 → 从注册表移除。
   *  essential 插件禁止卸载（只能 disable 进入降级模式）。
   *  仅允许卸载用户插件目录（plugins/）下的插件，core/ 插件不可卸载。 */
  async uninstall(id: string): Promise<void> {
    const inst = this.registry.get(id);
    if (!inst) throw new Error(`插件不存在: ${id}`);
    if (inst.manifest.essential) {
      throw new Error(`插件 "${id}" 是核心必要插件（essential=true），不可卸载——如需停用请使用 disable`);
    }
    // 只允许卸载用户插件目录下的插件
    if (!inst.dir.startsWith(this.userDir)) {
      throw new Error(`插件 "${id}" 是内置插件（core），不可卸载`);
    }
    return this.enqueue(id, async () => {
      const cur = this.registry.get(id);
      if (!cur) return;
      // 停止 + 回收全部副作用
      await this.stopInternal(cur);
      // 删除插件目录
      try {
        rmSync(cur.dir, { recursive: true, force: true });
        console.log(`[plugin] 已卸载插件 ${id}（目录已删除: ${cur.dir}）`);
      } catch (err) {
        console.warn(`[plugin] 插件目录删除失败（插件已从注册表移除）: ${err instanceof Error ? err.message : String(err)}`);
      }
      // 从注册表移除
      this.registry.delete(id);
      this.cleanSnaps(cur.dir, []); // 连同内容快照一起清理
      applyPluginCleanup(this.ctxBase.paths.data, this.bus, cur); // 私有存储按 manifest.cleanup 处理（数据归属可预期）
      this.bus.emit(EventBus.event('plugin.unloaded', { id }));
    });
  }
  // ---------- 热监听（仅用户插件目录） ----------
  watch(): void {
    this.hotWatcher.watch();
  }
  async dispose(): Promise<void> {
    this.offConfigWatch?.();
    this.offConfigWatch = undefined;
    if (this.configReloadTimer) clearTimeout(this.configReloadTimer);
    this.hotWatcher.dispose();
    for (const inst of [...this.registry.values()].reverse()) await this.stop(inst);
  }
}
