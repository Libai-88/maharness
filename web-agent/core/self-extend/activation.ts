/**
 * 插件激活流水线：校验 → 落盘 → 类型检查 → 试运行 → 装载。
 * 会话状态经 ActivationHost 传入，Session 不必为拆文件放开私有字段；
 * 每个阶段单独成函数，失败点与错误码一一对应。
 */
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { Capability, KernelLike } from '../../kernel/plugin-api';
import { PluginLoader, pluginFilePath, runPluginTrial } from '../../kernel/core-sdk/plugins';
import type { PluginDevelopmentGrant, TaskPluginBinding } from '../../kernel/core-sdk/tools';
import { assertPluginGrant } from './authorize';
import { lifecycle, reserved } from './shared';

type LoaderSetup = ConstructorParameters<typeof PluginLoader>[1];
type LoaderBus = ConstructorParameters<typeof PluginLoader>[0];
type Caps = <T extends Capability['kind']>(kind: T) => Extract<Capability, { kind: T }>[];

export interface ActivePlugin {
  loader: PluginLoader;
  binding: TaskPluginBinding;
}

export interface ActivationHost {
  readonly kernel: KernelLike;
  readonly config: LoaderSetup['config'];
  readonly bus: LoaderBus;
  readonly runId: string;
  readonly grant?: PluginDevelopmentGrant;
  readonly readOnly: boolean;
  readonly active: Map<string, ActivePlugin>;
  readonly retired: PluginLoader[];
  revision(): number;
  bumpVersion(): void;
  service(key: string): unknown;
  capabilities: Caps;
  persist(): void;
  event(type: string, data: Record<string, unknown>): void;
}

export interface ActivationDiagnostic {
  stage: string;
  code: string;
  message: string;
}

export interface ActivationRollback {
  stage: string;
  loaderDisposed: boolean;
  activePreserved: boolean;
  files: 'retained_for_diagnosis';
  previousVersionIntact: boolean;
}

export function activationError(
  host: ActivationHost,
  binding: TaskPluginBinding,
  stage: string,
  error: unknown,
  extra?: { diagnostics?: ActivationDiagnostic[]; loaderDisposed?: boolean },
): Error {
  const message = error instanceof Error ? error.message : String(error);
  const code = /^[A-Z_]+/.exec(message)?.[0] ?? 'PLUGIN_ACTIVATION_FAILED';
  const existing = (error as { diagnostics?: ActivationDiagnostic[] } | null)?.diagnostics;
  const diagnostics = existing?.length ? existing : extra?.diagnostics?.length ? extra.diagnostics : [{ stage, code, message }];
  const rollback: ActivationRollback = {
    stage,
    loaderDisposed: extra?.loaderDisposed === true,
    activePreserved: true,
    files: 'retained_for_diagnosis',
    previousVersionIntact: true,
  };
  const diagnosed = Object.assign(new Error(message), { code, diagnostics, rollback });
  host.event('plugin_activation_failed', {
    id: binding.id,
    hash: binding.hash,
    stage,
    code,
    diagnostics: diagnostics.length,
    rollback,
  });
  return diagnosed;
}

async function stage<T>(host: ActivationHost, binding: TaskPluginBinding, name: string, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if ((error as { diagnostics?: unknown } | null)?.diagnostics) throw error;
    throw activationError(host, binding, name, error);
  }
}

export async function activatePlugin(host: ActivationHost, binding: TaskPluginBinding): Promise<void> {
  await stage(host, binding, 'grant', () => assertPluginGrant(host, binding.manifest));
  await stage(host, binding, 'dependency', () => assertDependencyGraph(host, binding));
  const { root, directory } = await stage(host, binding, 'stage_files', () => stagePluginFiles(host, binding));
  await stage(host, binding, 'typecheck', () => assertPluginTypes(directory, binding.files));
  const trial = await stage(host, binding, 'trial', () => trialPlugin(host, binding));
  if (!trial.ok) throw activationError(host, binding, 'trial', new Error('PLUGIN_TRIAL_FAILED: ' + trial.error));
  host.event('plugin_validated', { id: binding.id, hash: binding.hash, checks: ['source', 'manifest', 'types', 'trial'] });
  const loader = await stage(host, binding, 'create_loader', () => createLoader(host, binding, root));
  await stage(host, binding, 'load', () => startLoader(host, binding, loader, directory));
}

/** 依赖必须先激活，且依赖链不能成环 */
function assertDependencyGraph(host: ActivationHost, binding: TaskPluginBinding): void {
  for (const dep of binding.manifest.requires ?? [])
    if (!host.active.has(dep) || dep === binding.id) throw new Error('PLUGIN_DEPENDENCY_NOT_ACTIVE: ' + dep);
  const visit = (id: string, path: Set<string>): void => {
    if (path.has(id)) throw new Error('PLUGIN_DEPENDENCY_CYCLIC');
    const manifest = id === binding.id ? binding.manifest : host.active.get(id)?.binding.manifest;
    for (const dep of manifest?.requires ?? []) visit(dep, new Set([...path, id]));
  };
  visit(binding.id, new Set());
}

/** 插件文件落到 run 私有目录；内容与已有文件不一致即视为版本冲突 */
function stagePluginFiles(host: ActivationHost, binding: TaskPluginBinding): { root: string; directory: string } {
  const root = join(host.kernel.paths.data, 'task-plugins', host.runId, binding.hash);
  const directory = join(root, 'plugins', binding.id);
  mkdirSync(directory, { recursive: true });
  if (!existsSync(join(root, 'kernel'))) symlinkSync(join(host.kernel.rootDir, 'kernel'), join(root, 'kernel'), 'junction');
  const manifest = { ...binding.manifest, enabled: true, lazy: false, requires: [] };
  writeFileSync(join(directory, 'plugin.json'), JSON.stringify(manifest));
  for (const [name, content] of Object.entries(binding.files)) {
    const file = pluginFilePath(directory, name);
    if (existsSync(file) && readFileSync(file, 'utf8') !== content) throw new Error('PLUGIN_VERSION_CONFLICT');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, 'utf8');
  }
  return { root, directory };
}

/** 用 typescript 编译一遍插件源码，只报插件目录内的错误 */
async function assertPluginTypes(directory: string, files: Record<string, string>): Promise<void> {
  const { default: ts } = await import('typescript');
  const program = ts.createProgram(
    Object.keys(files)
      .filter((name) => /\.[cm]?tsx?$/.test(name))
      .map((name) => join(directory, name)),
    {
      noEmit: true,
      strict: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      esModuleInterop: true,
    },
  );
  const diagnostics = ts
    .getPreEmitDiagnostics(program)
    .filter(
      (item) => item.category === ts.DiagnosticCategory.Error && item.file && !relative(directory, item.file.fileName).startsWith('..'),
    );
  if (!diagnostics.length) return;
  const error = new Error(
    'PLUGIN_TYPE_ERROR: ' +
      diagnostics
        .map((item) => ts.flattenDiagnosticMessageText(item.messageText, '\n'))
        .join('\n')
        .slice(0, 8000),
  );
  Object.assign(error, {
    diagnostics: diagnostics.slice(0, 30).map((item) => {
      const position = item.file?.getLineAndCharacterOfPosition(item.start ?? 0);
      return {
        stage: 'types',
        code: item.code,
        file: item.file ? relative(directory, item.file.fileName).replaceAll('\\', '/') : undefined,
        line: position ? position.line + 1 : undefined,
        column: position ? position.character + 1 : undefined,
        message: ts.flattenDiagnosticMessageText(item.messageText, '\n'),
      };
    }),
  });
  throw error;
}

/** 在隔离进程里试跑一次，依赖按传递闭包注入 */
function trialPlugin(host: ActivationHost, binding: TaskPluginBinding) {
  const dependencies = new Set<string>();
  const collect = (id: string) => {
    if (dependencies.has(id)) return;
    dependencies.add(id);
    for (const dep of host.active.get(id)?.binding.manifest.requires ?? []) collect(dep);
  };
  for (const dep of binding.manifest.requires ?? []) collect(dep);
  return runPluginTrial({
    id: binding.id,
    manifest: binding.manifest as unknown as Record<string, unknown>,
    source: binding.files['index.ts'] ?? '',
    files: binding.files,
    dependencies: [...host.active.values()]
      .filter((item) => dependencies.has(item.binding.id))
      .map((item) => ({ manifest: item.binding.manifest as unknown as Record<string, unknown>, files: item.binding.files })),
    timeoutMs: 15000,
  });
}

/** 组装 loader：内核视图、服务守卫、能力守卫都在这里挂上 */
function createLoader(host: ActivationHost, binding: TaskPluginBinding, root: string): PluginLoader {
  const paths = { ...host.kernel.paths, data: join(root, 'storage') };
  // 内核视图的回调可能在 loader 构造完成前触发：用持有者代替“先声明后赋值”的断言
  const holder: { loader?: PluginLoader } = {};
  const caps: Caps = (kind) => holder.loader?.capabilities(kind) ?? [];
  const checkService = (key: string) => {
    if (reserved.test(key) || [...host.active].some(([id, item]) => id !== binding.id && item.loader.serviceKeys().includes(key)))
      throw new Error('PLUGIN_SERVICE_CONFLICT: ' + key);
  };
  const secretsUnavailable = (): never => {
    throw new Error('PLUGIN_SECRETS_UNAVAILABLE');
  };
  const loader = new PluginLoader(
    host.bus,
    {
      kernel: buildView(host, binding, paths, holder, caps),
      paths,
      config: host.config,
      trace: host.kernel.trace,
      cache: host.kernel.cache,
      budget: host.kernel.budget,
      secrets: { available: () => false, encrypt: secretsUnavailable, decrypt: secretsUnavailable },
    },
    join(root, 'empty'),
    join(root, 'plugins'),
    {
      resolve: (key) => host.service(key),
      service: checkService,
      subscribe: (key, callback) => host.bus.on('scope.services.changed', () => callback(host.service(key))),
      subscribeCapabilities: (kind, callback) =>
        host.bus.on('scope.capabilities.changed', (event) => {
          if (!event.data || (event.data as { kind: string }).kind === kind) callback();
        }),
      changed: (kind) => {
        if (host.active.get(binding.id)?.loader === holder.loader) {
          host.bumpVersion();
          host.bus.emit({ type: 'scope.capabilities.changed', ts: Date.now(), data: { kind } });
        }
      },
      capability: capabilityGuard(host, binding, checkService),
    },
  );
  holder.loader = loader;
  return loader;
}

/** 插件看到的内核视图：能力、工具、服务解析都叠加上本会话（含正在装载的 loader） */
function buildView(
  host: ActivationHost,
  binding: TaskPluginBinding,
  paths: KernelLike['paths'],
  holder: { loader?: PluginLoader },
  caps: Caps,
): KernelLike {
  const base = host.kernel;
  return {
    ...base,
    rootDir: base.rootDir,
    paths,
    config: host.config,
    trace: base.trace,
    cache: base.cache,
    budget: base.budget,
    plugins: {
      ...base.plugins,
      capabilities: (kind) => [...host.capabilities(kind), ...caps(kind)],
      tools: () => [...host.capabilities('tool'), ...caps('tool')].map((cap) => cap.tool),
      list: () => [...host.active.values()].flatMap((item) => item.loader.list()),
      enable: async () => {
        throw new Error('USE_PLUGIN_LIFECYCLE_TOOLS');
      },
      disable: async () => {
        throw new Error('USE_PLUGIN_LIFECYCLE_TOOLS');
      },
      resolveService: (key) => holder.loader?.resolveService(key) ?? host.service(key),
      resolveTraced: (key) => {
        const value = holder.loader?.resolveService(key) ?? host.service(key);
        return value === undefined ? undefined : { provider: binding.id, value };
      },
      reloadChanged: async () => [],
      getDependencyVersion: () => host.revision(),
      bumpEnv: () => {
        throw new Error('GLOBAL_MUTATION_DENIED');
      },
    },
  };
}

/** 能力注册时的冲突与越权校验（工具名、服务键、其他能力标识） */
function capabilityGuard(host: ActivationHost, binding: TaskPluginBinding, checkService: (key: string) => void) {
  return (cap: Capability): void => {
    if (cap.kind === 'service') checkService('service:' + cap.service.id);
    if (cap.kind === 'tool') {
      const tool = cap.tool;
      if (
        lifecycle.has(tool.name) ||
        host.kernel.plugins.tools().some((item) => item.name === tool.name) ||
        [...host.active].some(([id, item]) => id !== binding.id && item.loader.tools().some((existing) => existing.name === tool.name))
      )
        throw new Error('TOOL_DEFINITION_CONFLICT: ' + tool.name);
      if (tool.permissions?.some((permission) => !host.grant?.permissions.includes(permission)))
        throw new Error('PLUGIN_PERMISSION_NOT_AUTHORIZED');
      if (tool.delegates && !tool.permissions.includes('delegate')) throw new Error('PLUGIN_PERMISSION_NOT_AUTHORIZED');
      const handler = tool.handler;
      tool.handler = (args, context) =>
        handler(args, { ...context, delegate: tool.permissions.includes('delegate') ? context.delegate : undefined });
    }
    if (cap.kind !== 'tool' && cap.kind !== 'listener' && cap.kind !== 'api' && cap.kind !== 'service') {
      const key = (value: Capability) => {
        const item = value as unknown as Record<string, { id?: string; name?: string }>;
        const def = item[value.kind];
        return def?.id ?? def?.name;
      };
      if (
        [...host.active].some(
          ([id, item]) => id !== binding.id && item.loader.capabilities(cap.kind).some((existing) => key(existing) === key(cap)),
        )
      )
        throw new Error('PLUGIN_CAPABILITY_CONFLICT');
    }
  };
}

/** 装载并启动；任何一步失败都 dispose，避免半残余 loader 留在内存里 */
async function startLoader(host: ActivationHost, binding: TaskPluginBinding, loader: PluginLoader, directory: string): Promise<void> {
  let currentStage = 'register';
  try {
    const instance = await loader.register(directory);
    if (!instance)
      throw new Error(
        loader
          .diagnostics()
          .map((item) => item.message)
          .join('\n'),
      );
    currentStage = 'start';
    await loader.start(instance);
    if (instance.state !== 'started') throw new Error(instance.error ?? 'PLUGIN_START_FAILED');
    const previous = host.active.get(binding.id);
    host.active.set(binding.id, { loader, binding });
    host.bus.emit({ type: 'scope.services.changed', ts: Date.now() });
    host.bus.emit({ type: 'scope.capabilities.changed', ts: Date.now() });
    if (previous) host.retired.push(previous.loader);
    host.bumpVersion();
    binding.state = 'active';
    delete binding.error;
    host.persist();
    host.event('plugin_activated', { id: binding.id, hash: binding.hash, scope: binding.scope });
  } catch (error) {
    let disposed = false;
    try {
      await loader.dispose();
      disposed = true;
    } catch {
      disposed = false;
    }
    const loaderDiagnostics = loader.diagnostics().map((item) => ({
      stage: currentStage,
      code: 'PLUGIN_LOADER_DIAGNOSTIC',
      message: item.message,
    }));
    throw activationError(host, binding, currentStage, error, { diagnostics: loaderDiagnostics, loaderDisposed: disposed });
  }
}
