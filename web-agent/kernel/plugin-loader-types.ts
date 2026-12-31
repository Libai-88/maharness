/** 插件加载器内部共享数据结构与纯工具函数（跨模块加载机制内部使用，非公共 SDK 契约面）。 */
/** 插件加载器内部共享数据结构与纯工具函数（跨模块加载机制内部使用，非公共 SDK 契约面）。 */
import { EventBus } from './bus';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { OutboundRecord, PluginContext, PluginStorage } from './types';
import { fileDigest } from './plugin-snapshot';
import { capabilityDiscoveryOf, manifestLimit } from './plugin-manifest';
import type { Capability, NavDef, Plugin, PluginManifest, ToolDef } from './types';
import { EffectScope } from './scope';
import type { ProcessPluginHost } from './plugin-process';
export type PluginState = 'registered' | 'loaded' | 'started' | 'stopped' | 'loading' | 'unloading' | 'error';
export interface PluginInstance {
  manifest: PluginManifest;
  dir: string;
  state: PluginState;
  plugin?: Plugin;
  processHost?: ProcessPluginHost;
  caps: Capability[];
  /** 可逆效应作用域：插件全部副作用的逆元在此累积，卸载按 LIFO 恢复 */
  scope: EffectScope;
  /** 动态提供的服务键（ctx.provide 登记，供依赖图谱可查） */
  provides: string[];
  /** v3 智能重载：依赖声明收集器——插件在 buildContext 里通过 inject/onCapabilities/
   *  watchConfig 登记「我依赖了哪些事实」；recomputeSignature 据此重算依赖签名。 */
  depHooks: (() => string)[];
  /** v3 智能重载：本插件当前依赖签名（由 depHooks 重算，与 factVersion 比对）；
   *  签名变化 → reloadChanged 重载；未变化 → 保留实例（零抖动） */
  depSignature: string;
  /** v3.1 下次 reload 强制刷新 ESM 模块记录：依赖签名变化（如 env 变更）触发 reload
   *  时，目录内容未变 → 默认 URL 命中 Node 模块缓存 → 新值不生效。
   *  置位后 reloadInternal 给入口 URL 追加 `&r=` 维度打破缓存，消费后立即复位。 */
  forceFresh?: boolean;
  /** 实际加载目录：插件目录的内容快照（见 plugin-snapshot）。dir 是身份目录
   *  （manifest 读取 / 目录监听 / 展示），loadDir 是模块基址——内容一变即换目录，
   *  整张模块图随之重建，依赖文件的改动由此真正生效。 */
  loadDir: string;
  /** 本次加载的内容聚合哈希（入口 URL 版本 + 快照清理依据） */
  loadHash: string;
  /** 本生命周期登记的界外发射数（ctx.outbound）：卸载摘要里可见，不随作用域回收 */
  outboundCount?: number;
  /** 上下文配置拦截层，后注册层优先。 */
  configOverrides: Record<string, unknown>[];
  error?: string;
  /** 熔断器状态：连续失败计数 + 熔断激活时间 */
  circuitBreaker: {
    failures: number;
    /** 熔断激活的 mono timestamp（0 = 未激活） */
    openedAt: number;
  };
  userDisabled?: boolean; // 用户显式停用：重启不得静默撤销该决定
}
export interface ProviderBinding {
  pluginId: string;
  value: unknown;
  /** 提供时刻 mono 序 + 墙钟（用于可视化「何时被谁提供」） */
  seq: number;
  ts: number;
  /** 接管优先级（大者胜；同值先到者胜）。缺省 0 = 与内核内置默认同权。 */
  priority: number;
  /** 是否已进入仲裁（发布过）。注册期登记的候选此位为 false，由 startInternal 统一激活；
   *  防止「启动期补发布」把已生效的绑定再次当作新声明发布（重复事件/错误语义）。 */
  published?: boolean;
}
export interface ToolCatalogEntry {
  pluginId: string;
  tool: ToolDef;
  /** 被同名的更高优先级工具遮蔽时，记录胜出者插件 id */
  shadowedBy?: string;
}
/** 同名工具冲突消解：非 MCP 优先于 MCP；同源按插件 id 字典序，保证顺序稳定。 */
export function resolveToolConflicts(entries: ToolCatalogEntry[]): ToolCatalogEntry[] {
  const list = entries.map((entry) => ({ ...entry }));
  const winners = new Map<string, ToolCatalogEntry>();
  for (const entry of list) {
    const name = entry.tool.name;
    const current = winners.get(name);
    if (!current) {
      winners.set(name, entry);
      continue;
    }
    const currentIsMcp = current.pluginId === 'mcp' || name.startsWith('mcp_');
    const nextIsMcp = entry.pluginId === 'mcp' || name.startsWith('mcp_');
    if (currentIsMcp && !nextIsMcp) {
      current.shadowedBy = entry.pluginId;
      winners.set(name, entry);
    } else {
      entry.shadowedBy = current.pluginId;
    }
  }
  return list;
}
interface SuggestRule {
  pattern: RegExp;
  text: string | ((raw: string) => string);
}
/** 常见错误 → 修复建议规则表（顺序与原 if-return 链严格一致，圈复杂度收敛为表查找）。 */
const SUGGEST_RULES: SuggestRule[] = [
  {
    pattern: /缺少依赖|missing dep|依赖未加载/,
    text: (raw) => {
      const dep = raw.match(/依赖[插件:\s]+[:：]?\s*(\S+)/)?.[1] ?? 'xxx';
      return `请先安装并启用依赖插件「${dep}」，然后重试。可在插件市场搜索或手动创建 plugins/${dep}/ 目录。`;
    },
  },
  {
    pattern: /配置校验失败|(?=.*config)(?=.*validation)/,
    text: '请检查 config.json 中该插件的配置项是否符合 schema 要求（类型/必填/范围），修正后重载插件。',
  },
  {
    pattern: /超时|timeout/,
    text: '插件启动/加载超时，可能在 onLoad/onStart 中执行了耗时操作或死循环。请检查插件代码中的异步操作是否有 await 遗漏或无限循环。',
  },
  {
    pattern: /plugin\.json 解析失败|(?=.*syntax)(?=.*json)/,
    text: 'plugin.json 格式错误（JSON 语法），请用 JSON 校验器检查格式后修复。',
  },
  {
    pattern: /cannot find|does not exist|(?=.*模块)(?=.*找不到)/,
    text: '入口文件不存在或路径错误，请检查 plugin.json 中 "entry" 字段指向的文件是否存在于插件目录中。',
  },
  {
    pattern: /id 冲突|(?=.*id)(?=.*不一致)/,
    text: '插件 id 与已注册的插件冲突。请修改 plugin.json 中的 "id" 为唯一值（仅小写字母/数字/连字符）。',
  },
  { pattern: /熔断|circuit breaker/, text: '插件连续失败已进入熔断保护。系统会在冷却期后自动重试。如需立即重试，请手动触发"重载"。' },
  { pattern: /permission|eacces|权限/, text: '文件权限不足。请检查插件目录的读写权限，或以管理员身份运行。' },
];
/** 常见错误 → 修复建议映射：将技术性错误信息翻译为用户可操作的指引（无匹配返回 undefined）。 */
export function suggestFix(errorMsg: string): string | undefined {
  if (!errorMsg) return undefined;
  const lower = errorMsg.toLowerCase();
  const hit = SUGGEST_RULES.find((r) => r.pattern.test(lower));
  if (!hit) return undefined;
  return typeof hit.text === 'function' ? hit.text(errorMsg) : hit.text;
}
/** 全量工具目录（含被遮蔽项）纯投影：按插件 id 字典序 + 注册序保证 L3 前缀稳定。 */
export function collectToolCatalog(registry: Map<string, PluginInstance>): ToolCatalogEntry[] {
  const entries: ToolCatalogEntry[] = [];
  for (const id of [...registry.keys()].sort()) {
    const inst = registry.get(id);
    if (!inst || inst.state !== 'started') continue;
    for (const cap of inst.caps) {
      if (cap.kind !== 'tool') continue;
      const capabilities = capabilityDiscoveryOf(inst.manifest, cap.tool.name);
      entries.push({
        pluginId: id,
        tool: {
          ...cap.tool,
          discovery: {
            ...cap.tool.discovery,
            pluginId: id,
            pluginVersion: inst.manifest.version,
            ...(capabilities.length ? { capabilities } : {}),
          },
        },
      });
    }
  }
  return resolveToolConflicts(entries);
}
/** module 模式的 UI 入口 URL（路径不得越界，版本取内容哈希）。 */
function moduleUrlOf(inst: PluginInstance): string | null {
  const nav = inst.manifest.nav;
  if (!nav || nav.mode !== 'module' || !nav.module) return null;
  const rel = nav.module.replace(/^\/+/, '');
  if (!rel || rel.includes('..')) return null;
  const digest = fileDigest(join(inst.dir, 'ui', rel));
  return digest ? `/api/plugins/${inst.manifest.id}/ui/${rel}?v=${digest}` : null;
}
function collectNavItems(
  registry: Map<string, PluginInstance>,
): { pluginId: string; name: string; mount: string; nav: NavDef; moduleUrl: string | null }[] {
  const out: { pluginId: string; name: string; mount: string; nav: NavDef; moduleUrl: string | null }[] = [];
  for (const id of [...registry.keys()].sort()) {
    const inst = registry.get(id);
    if (!inst || inst.state !== 'started' || !inst.manifest.nav) continue;
    const api = inst.caps.find((c) => c.kind === 'api');
    if (!api || api.kind !== 'api') continue;
    out.push({
      pluginId: inst.manifest.id,
      name: inst.manifest.name,
      mount: api.api.mount,
      nav: inst.manifest.nav,
      moduleUrl: moduleUrlOf(inst),
    });
  }
  return out;
}
/** 插件对外管理投影聚合：一次遍历产出导航与 API 路由清单。 */
export function collectPluginProjections(registry: Map<string, PluginInstance>): {
  nav: ReturnType<typeof collectNavItems>;
  apiRoutes: { pluginId: string; mount: string; router: unknown }[];
} {
  const apiRoutes: { pluginId: string; mount: string; router: unknown }[] = [];
  for (const inst of registry.values()) {
    if (inst.state !== 'started') continue;
    for (const cap of inst.caps)
      if (cap.kind === 'api') apiRoutes.push({ pluginId: inst.manifest.id, mount: cap.api.mount, router: cap.api.router });
  }
  return { nav: collectNavItems(registry), apiRoutes };
}
function storageUsage(dir: string): { bytes: number; files: number } {
  if (!existsSync(dir)) return { bytes: 0, files: 0 };
  let bytes = 0;
  let files = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    files++;
    try {
      bytes += statSync(join(dir, entry.name)).size;
    } catch {
      /* 忽略瞬时消失 */
    }
  }
  return { bytes, files };
}
export function makePluginStorage(dataDir: string, inst: PluginInstance): PluginStorage {
  const dir = join(dataDir, 'plugins', inst.manifest.id);
  const at = (name: string): string => join(dir, basename(name));
  const maxBytes = manifestLimit(inst.manifest.limits?.maxStorageBytes);
  const maxFiles = manifestLimit(inst.manifest.limits?.maxStorageFiles);
  return {
    dir,
    read: (name) => {
      try {
        return readFileSync(at(name), 'utf-8');
      } catch {
        return null;
      }
    },
    write: (name, content) => {
      const target = at(name);
      const current = storageUsage(dir);
      const nextBytes = current.bytes - (existsSync(target) ? statSync(target).size : 0) + Buffer.byteLength(content, 'utf8');
      const nextFiles = current.files + (existsSync(target) ? 0 : 1);
      if (maxBytes > 0 && nextBytes > maxBytes)
        throw new Error(`插件 ${inst.manifest.id} 私有存储超出配额（${nextBytes} > ${maxBytes} 字节）`);
      if (maxFiles > 0 && nextFiles > maxFiles)
        throw new Error(`插件 ${inst.manifest.id} 私有存储文件数超出配额（${nextFiles} > ${maxFiles}）`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(target, content, 'utf-8');
    },
    list: () => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
    remove: (name) => {
      try {
        rmSync(at(name), { force: true });
      } catch {
        /* 已不存在 */
      }
    },
  };
}
export function makePluginOutbound(dataDir: string, bus: EventBus, inst: PluginInstance): PluginContext['outbound'] {
  const file = join(dataDir, 'outbound', `${inst.manifest.id}.jsonl`);
  return {
    record: (rec: OutboundRecord) => {
      inst.outboundCount = (inst.outboundCount ?? 0) + 1;
      try {
        mkdirSync(dirname(file), { recursive: true });
        appendFileSync(file, `${JSON.stringify({ ts: Date.now(), ...rec })}\n`, 'utf-8');
      } catch {
        /* 台账写失败不影响插件运行 */
      }
      bus.emit(EventBus.event('plugin.outbound', { id: inst.manifest.id, kind: rec.kind, detail: rec.detail }));
    },
  };
}
export function makeResources(scope: EffectScope, pluginId: string): PluginContext['resources'] {
  const safeRun = (fn: () => void | Promise<void>) => {
    void Promise.resolve()
      .then(fn)
      .catch((error) => console.warn(`[plugin] ${pluginId} timer failed`, error));
  };
  return {
    defer: (dispose) => {
      let done = false;
      const once = () => {
        if (done) return;
        done = true;
        return dispose();
      };
      const detach = scope.add(once);
      return () => {
        detach();
        void Promise.resolve()
          .then(once)
          .catch((error) => console.warn(`[plugin] ${pluginId} resource cleanup failed`, error));
      };
    },
    timeout: (callback, milliseconds) => {
      const timer = setTimeout(() => {
        detach();
        if (scope.isArmed) safeRun(callback);
      }, milliseconds);
      const detach = scope.add(() => clearTimeout(timer));
      return () => {
        detach();
        clearTimeout(timer);
      };
    },
    interval: (callback, milliseconds) => {
      const timer = setInterval(() => {
        if (scope.isArmed) safeRun(callback);
      }, milliseconds);
      const detach = scope.add(() => clearInterval(timer));
      return () => {
        detach();
        clearInterval(timer);
      };
    },
  };
}
/** 插件运行时实例初始结构统一工厂（消除 register / reload / rollback 三处字面量重复）。 */
export function makePluginInstance(
  init: Pick<PluginInstance, 'manifest' | 'dir' | 'loadDir' | 'loadHash'> & Partial<PluginInstance>,
): PluginInstance {
  return {
    state: 'registered',
    caps: [],
    scope: new EffectScope(),
    provides: [],
    depHooks: [],
    configOverrides: [],
    depSignature: '',
    ...init,
    circuitBreaker: init.circuitBreaker ?? { failures: 0, openedAt: 0 },
  };
}
