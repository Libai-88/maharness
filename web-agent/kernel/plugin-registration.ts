/** 插件注册预检、进程宿主构造、拓扑排序、热重载权限/回滚与目录监听重扫（纯跨插件机制）。 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, watch } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { EventBus } from './bus';
import { EffectScope } from './scope';
import { SNAPSHOT_SUFFIX } from './plugin-snapshot';
import { validatePluginManifest } from './plugin-manifest';
import { reviewPluginRuntimeSource } from './plugin-review';
import { pluginLockEntryOf, readPluginLock, verifyPluginLock } from './plugin-lock';
import { ProcessPluginHost } from './plugin-process';
import type { PluginInstance } from './plugin-loader-types';
import type { Capability, Plugin, PluginManifest } from './types';
export function topoSortPlugins(insts: PluginInstance[]): PluginInstance[] {
  const byId = new Map(insts.map((i) => [i.manifest.id, i]));
  const indeg = new Map<string, number>();
  const dependents = new Map<string, string[]>(); // dep id → 依赖它的插件 id 列表
  for (const inst of insts) {
    if (!indeg.has(inst.manifest.id)) indeg.set(inst.manifest.id, 0);
    for (const dep of inst.manifest.requires ?? []) {
      if (!byId.has(dep)) continue; // 缺失依赖在注册阶段已报错，不构成启动序边
      dependents.set(dep, [...(dependents.get(dep) ?? []), inst.manifest.id]);
      indeg.set(inst.manifest.id, (indeg.get(inst.manifest.id) ?? 0) + 1);
    }
  }
  const queue = insts.filter((i) => (indeg.get(i.manifest.id) ?? 0) === 0).map((i) => i.manifest.id);
  const out: PluginInstance[] = [];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    const inst = byId.get(id);
    if (inst) out.push(inst);
    for (const next of dependents.get(id) ?? []) {
      const d = (indeg.get(next) ?? 0) - 1;
      indeg.set(next, d);
      if (d === 0) queue.push(next);
    }
  }
  if (out.length < insts.length) {
    const cyclic = insts.filter((i) => !out.includes(i)).map((i) => i.manifest.id);
    console.error(`[plugin] 依赖环检测：以下插件互相依赖（requires 成环），跳过启动：${cyclic.join(' → ')}`);
  }
  return out;
}
export function keepActiveManifest(dir: string, fallback: PluginManifest): boolean {
  let manifest = fallback;
  try {
    const parsed = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf-8')) as PluginManifest;
    if (parsed && parsed.id === manifest.id) manifest = parsed;
  } catch {
    /* 用内存中的 manifest 兜底 */
  }
  return !(manifest.enabled === false || manifest.lazy);
}
export function assertReloadPermissionAllowed(
  oldPermissions: NonNullable<PluginManifest['permissions']>,
  freshManifest: PluginManifest,
): void {
  const registryId = freshManifest.id;
  if (!freshManifest.permissions) throw new Error(`新版本 plugin.json 缺少 permissions（${registryId}）`);
  for (const [kind, names] of Object.entries(freshManifest.permissions.capabilities)) {
    const allowed = oldPermissions.capabilities[kind as Capability['kind']] ?? [];
    if (!allowed.includes('*') && names?.some((name) => !allowed.includes(name)))
      throw new Error('热加载不能扩大插件权限，请由用户重新安装并授权');
  }
  if (
    JSON.stringify(freshManifest.permissions.runtime ?? {}) !== JSON.stringify(oldPermissions.runtime ?? {}) ||
    JSON.stringify(freshManifest.permissions.dependencies ?? []) !== JSON.stringify(oldPermissions.dependencies ?? [])
  )
    throw new Error('热加载不能更改插件运行时权限或依赖，请由用户重新安装并授权');
}
interface ReloadRollbackParams {
  registryId: string;
  inst: PluginInstance;
  fresh: PluginInstance;
  oldManifest: PluginManifest;
  oldModule?: Plugin;
  oldLoadDir: string;
  start: boolean;
  reason: string;
}
interface ReloadRollbackHost {
  runLoad(inst: PluginInstance): Promise<void>;
  startInternal(inst: PluginInstance): Promise<void>;
  cleanSnaps(dir: string, keep: string[]): void;
  commit(id: string, inst: PluginInstance): void;
  emit(event: string, payload: Record<string, unknown>): void;
}
async function buildRollbackInstance(params: ReloadRollbackParams, host: ReloadRollbackHost): Promise<PluginInstance> {
  const rollback: PluginInstance = {
    manifest: params.oldManifest,
    dir: params.inst.dir,
    loadDir: params.oldLoadDir,
    loadHash: params.inst.loadHash,
    state: 'registered',
    caps: [],
    scope: new EffectScope(),
    provides: [],
    configOverrides: [],
    plugin: params.oldModule,
    depHooks: [],
    depSignature: params.inst.depSignature,
    circuitBreaker: { ...params.inst.circuitBreaker },
  };
  await host.runLoad(rollback);
  if (params.start && rollback.manifest.enabled !== false && !rollback.manifest.lazy) await host.startInternal(rollback);
  host.commit(params.registryId, rollback);
  host.cleanSnaps(params.inst.dir, [params.oldLoadDir]);
  return rollback;
}
/** 事务回滚执行器：丢弃半成品并用旧模块重建；回滚仍失败时登记 error 态（与原语义一致不向外抛出）。 */
export async function runReloadRollback(host: ReloadRollbackHost, params: ReloadRollbackParams): Promise<void> {
  try {
    await params.fresh.scope.dispose();
    const rollback = await buildRollbackInstance(params, host);
    if (rollback.state === 'error') {
      const rbErr = rollback.error ?? '回滚后的旧版本仍未能启动';
      console.error(`[plugin] ${params.registryId} 新版本失败且旧版本也未能恢复: ${params.reason} / ${rbErr}`);
      host.emit('plugin.error', { id: params.registryId, error: `${params.reason}；回滚未恢复: ${rbErr}`, rollback: true });
      throw new Error(`热重载失败且回滚未恢复: ${rbErr}`);
    }
    console.warn(`[plugin] ${params.registryId} 新版本加载失败，已回滚到旧版本: ${params.reason}`);
    host.emit('plugin.error', { id: params.registryId, error: params.reason, rollback: true });
    host.emit('plugin.reloaded', { id: params.registryId, rollback: true });
  } catch (err2) {
    const msg2 = err2 instanceof Error ? err2.message : String(err2);
    params.inst.state = 'error';
    params.inst.error = `${params.reason}；回滚失败: ${msg2}`;
    host.commit(params.registryId, params.inst);
    host.emit('plugin.error', { id: params.registryId, error: params.inst.error });
  }
}
function checkEnforcedLock(rootDir: string, userDir: string, dir: string, manifest: PluginManifest, enabled: boolean): void {
  if (!enabled) return;
  const a = resolve(dir).toLowerCase();
  const b = `${resolve(userDir).toLowerCase()}${sep}`;
  if (!a.startsWith(b)) return;
  const lock = readPluginLock(rootDir);
  if (lock.error) throw new Error(`plugins-lock.json 无效: ${lock.error}`);
  if (!lock.data) throw new Error('plugins.enforceLock=true 但未找到 plugins-lock.json');
  const verified = verifyPluginLock(pluginLockEntryOf(lock.data, manifest.id), dir, manifest);
  if (!verified.ok) throw new Error(`插件 ${manifest.id} 未通过锁文件校验: ${verified.errors.join('；')}`);
}
export function preflightPluginManifest(
  dir: string,
  rootDir: string,
  userDir: string,
  config: { get<T>(key: string, def?: T): T },
): PluginManifest {
  const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf-8')) as PluginManifest;
  validatePluginManifest(manifest);
  const runtime = manifest.permissions?.runtime;
  if (runtime) {
    const entryFile = join(dir, manifest.entry);
    const rel = relative(dir, entryFile);
    if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) {
      throw new Error(`插件 ${manifest.id} entry 越出插件目录: ${manifest.entry}`);
    }
    const review = reviewPluginRuntimeSource(readFileSync(entryFile, 'utf-8'), runtime, {
      allowedDependencies: config.get<string[]>('plugins.allowedDependencies', []),
    });
    if (!review.ok) {
      throw new Error(`插件 ${manifest.id} 运行时能力审查失败: ${review.issues.map((issue) => issue.message).join('；')}`);
    }
  }
  checkEnforcedLock(rootDir, userDir, dir, manifest, config.get<boolean>('plugins.enforceLock', false));
  return manifest;
}
export function createProcessPluginHost(opts: {
  manifest: PluginManifest;
  loadDir: string;
  storageDir: string;
  configSection: Record<string, unknown>;
  sandboxRoot: string;
  bus: EventBus;
}): ProcessPluginHost {
  const { manifest } = opts;
  return new ProcessPluginHost({
    manifest,
    loadDir: opts.loadDir,
    storageDir: opts.storageDir,
    config: opts.configSection,
    timeoutMs: manifest.execution?.timeoutMs ?? 30_000,
    memoryMb: manifest.execution?.memoryMb ?? 256,
    runtime: manifest.permissions?.runtime
      ? {
          network: manifest.permissions.runtime.network,
          networkAllowlist: manifest.permissions.runtime.networkAllowlist,
          filesystem: manifest.permissions.runtime.filesystem,
          sandboxRoot: opts.sandboxRoot,
        }
      : undefined,
    bus: opts.bus,
    eventBus: opts.bus,
    logger: {
      info: (msg, meta) => console.log(`[${manifest.id}] ${msg}`, meta ?? ''),
      warn: (msg, meta) => console.warn(`[${manifest.id}] ${msg}`, meta ?? ''),
      error: (msg, meta) => console.error(`[${manifest.id}] ${msg}`, meta ?? ''),
      debug: (msg, meta) => {
        if (process.env.DEBUG) console.debug(`[${manifest.id}] ${msg}`, meta ?? '');
      },
    },
  });
}
interface PluginWatchState {
  watcher?: ReturnType<typeof watch>;
  reloadTimer?: NodeJS.Timeout;
  pendingPaths?: string[];
  rescanning: boolean;
  pendingRescan: boolean;
  dirMtimes: Map<string, number>;
}
interface PluginWatcherDeps {
  dataDir: string;
  userDir: string;
  registry: Map<string, PluginInstance>;
  bus: EventBus;
  register(dir: string): Promise<PluginInstance | undefined>;
  start(inst: PluginInstance): Promise<void>;
  stop(inst: PluginInstance): Promise<void>;
  reload(id: string, start?: boolean): Promise<void>;
  cleanSnaps(dir: string, keep: string[]): void;
  onRescanStart(): void;
}
export interface PluginWatcherController {
  watch(): void;
  dispose(): void;
}
function watchStart(state: PluginWatchState, deps: PluginWatcherDeps): void {
  if (!existsSync(deps.userDir)) return;
  state.watcher?.close();
  try {
    state.watcher = watch(deps.userDir, { recursive: true }, (_event, filename) => {
      clearTimeout(state.reloadTimer);
      if (!state.pendingPaths) state.pendingPaths = [];
      state.pendingPaths.push(filename ? String(filename).replace(/\\/g, '/') : '');
      state.reloadTimer = setTimeout(() => {
        const paths = state.pendingPaths ?? [];
        state.pendingPaths = [];
        void handleFileChange(state, deps, paths);
      }, 500);
    });
    state.watcher.unref?.();
  } catch (err) {
    console.warn('[plugin] 目录监听不可用（Windows 递归监听失败时退化为手动 reload）:', err);
  }
}
function snapshotMtime(dir: string): number {
  let m = 0;
  for (const p of [dir, join(dir, 'plugin.json')]) {
    try {
      m = Math.max(m, statSync(p).mtimeMs);
    } catch {
      /* 忽略：目录可能已被删除 */
    }
  }
  return m;
}
async function rescanUserPlugins(state: PluginWatchState, deps: PluginWatcherDeps): Promise<void> {
  deps.onRescanStart();
  const now = new Set<string>();
  if (existsSync(deps.userDir)) {
    for (const e of await readdir(deps.userDir, { withFileTypes: true })) {
      if (!e.isDirectory() || SNAPSHOT_SUFFIX.test(e.name) || !existsSync(join(deps.userDir, e.name, 'plugin.json'))) continue;
      now.add(e.name);
      const existing = [...deps.registry.values()].find((i) => basename(i.dir) === e.name);
      if (existing) await deps.reload(existing.manifest.id, !(existing.manifest.enabled === false || existing.manifest.lazy));
      else {
        const inst = await deps.register(join(deps.userDir, e.name));
        if (inst && inst.manifest.enabled !== false && !inst.manifest.lazy) await deps.start(inst);
      }
    }
  }
  for (const inst of [...deps.registry.values()]) {
    if (inst.dir.startsWith(deps.userDir) && !now.has(basename(inst.dir))) {
      await deps.stop(inst);
      deps.registry.delete(inst.manifest.id);
      state.dirMtimes.delete(inst.dir);
      deps.cleanSnaps(inst.dir, []);
      applyPluginCleanup(deps.dataDir, deps.bus, inst);
      deps.bus.emit(EventBus.event('plugin.unloaded', { id: inst.manifest.id }));
    }
  }
}
async function handleFileChange(state: PluginWatchState, deps: PluginWatcherDeps, changedPaths: string[]): Promise<void> {
  if (state.rescanning) {
    state.pendingRescan = true;
    return;
  }
  const source = changedPaths.filter((p) => p && !SNAPSHOT_SUFFIX.test(p.split('/')[0] ?? ''));
  if (changedPaths.length > 0 && source.length === 0) return;
  state.rescanning = true;
  try {
    const first = source[0]?.split('/')[0] ?? '';
    const target = first ? [...deps.registry.values()].find((i) => i.dir.startsWith(deps.userDir) && basename(i.dir) === first) : undefined;
    if (target) {
      if (!existsSync(target.dir)) {
        await rescanUserPlugins(state, deps);
        return;
      }
      if (source.length === 1 && source[0] === first) {
        const mtime = snapshotMtime(target.dir);
        const prev = state.dirMtimes.get(target.dir);
        state.dirMtimes.set(target.dir, mtime);
        if (prev === mtime) return;
      }
      await deps.reload(target.manifest.id, keepActiveManifest(target.dir, target.manifest));
      return;
    }
    await rescanUserPlugins(state, deps);
  } finally {
    state.rescanning = false;
    if (state.pendingRescan) {
      state.pendingRescan = false;
      void handleFileChange(state, deps, []);
    }
  }
}
export function createPluginWatcher(deps: PluginWatcherDeps): PluginWatcherController {
  const state: PluginWatchState = { rescanning: false, pendingRescan: false, dirMtimes: new Map() };
  return {
    watch: () => watchStart(state, deps),
    dispose: () => {
      state.watcher?.close();
      state.watcher = undefined;
      clearTimeout(state.reloadTimer);
    },
  };
}
export function applyPluginCleanup(dataDir: string, bus: EventBus, inst: PluginInstance): void {
  const strategy = inst.manifest.cleanup ?? 'keep';
  const dir = join(dataDir, 'plugins', inst.manifest.id);
  try {
    if (strategy === 'purge') rmSync(dir, { recursive: true, force: true });
    else if (strategy === 'archive' && existsSync(dir)) {
      const target = join(dataDir, 'archive', `${inst.manifest.id}-${Date.now()}`);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(dir, target, { recursive: true });
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (err) {
    console.warn(`[plugin] ${inst.manifest.id} 私有存储清理失败（${strategy}）:`, err instanceof Error ? err.message : String(err));
  }
  bus.emit(EventBus.event('plugin.cleanup', { id: inst.manifest.id, strategy, dir, outbound: inst.outboundCount ?? 0 }));
}
