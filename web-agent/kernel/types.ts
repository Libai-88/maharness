// kernel/types.ts —— 内核全局契约：事件、插件、工具、Trace、LLM 类型；所有模块共享，禁止循环依赖。
import type { TokenizerAdapter } from './tokens';
import type { SecretBox } from './secret-box';
import type {
  CacheCapabilityOverride,
  CacheFeedback,
  CacheStats,
  CacheUsageMeta,
  CacheWriteByTtl,
  ChatCachePlan,
  TraceCacheMeta,
} from './cache-types';
// ============ 事件 ============
export interface Event<T = unknown> {
  type: string; // 域.对象.动作，如 agent.turn.started
  traceId?: string; // 关联执行轨迹
  ts: number; // 时间戳(ms)
  data?: T;
  /** waterfall 派发时由 EventBus 注入；普通事件不存在。 */
  next?: (data?: unknown) => unknown;
}
export type EventListener = (e: Event) => unknown | Promise<unknown>;
// ============ 插件 ============
export interface PluginManifest {
  /** v3 is the authoring contract. v2 remains accepted through the loader adapter. */
  apiVersion: 2 | 3;
  id: string;
  name: string;
  version: string;
  entry: string; // 入口文件（相对插件目录）
  /** 宿主插件 API 兼容范围；缺省表示兼容当前 API（旧 manifest 兼容）。 */
  compatibility?: {
    api?: { min?: string; max?: string };
  };
  enabled?: boolean; // 默认 true；false = 声明停用（不自动启动）
  requires?: string[]; // 依赖的插件 id（先加载）
  /** 显式 capability 注册许可；一旦声明，未列出的类型或名称均拒绝。缺省表示本机 trusted 兼容模式。 */
  permissions: {
    capabilities: Partial<Record<Capability['kind'], string[]>>;
    /** 插件外部依赖清单（仅记录已通过 plugins.allowedDependencies 的包）。 */
    dependencies?: string[];
    /** 运行时能力声明：声明后 loader 在加载前审查源码，越界直接拒绝。 */
    runtime?: {
      filesystem?: 'none' | 'storage' | 'sandbox' | 'full';
      network?: 'none' | 'allowlist' | 'full';
      /** network=allowlist 时的出口主机白名单；支持 `example.com`、`*.example.com`、`host:port`。 */
      networkAllowlist?: string[];
      process?: boolean;
    };
  };
  lazy?: boolean; // 默认 false；true = 惰性加载（注册可见但默认不启动，
  // 能力不进入上下文；LLM 需要时用 enable_plugin 激活，类似 OS 驱动按需加载）
  /** 核心必要插件：即使 enabled=false 也不允许完全卸载（卸载=丧失关键能力）。
   *  disable 时进入降级模式（服务返回 503），而非彻底移除。 */
  essential?: boolean;
  /** 声明本插件提供的服务键（coeffect provide 的声明式预览，供依赖图谱/插件面板可查；
   *  实际提供以运行时 ctx.provide 为准——声明只读，动态提供才算数） */
  provides?: string[];
  /** 插件配置 schema（JSONSchema 子集，见 kernel/validate.ts——与工具 outputSchema 同一引擎）。
   *  声明后，onLoad 前用 config.<pluginId>.* 的当前值做机器校验：不合规 → 注册失败/热重载回滚。
   *  支持的子集：type(含 object/array/string/number/integer/boolean/null) / properties / required /
   *  items / enum / minimum / maximum / minLength / maxLength。超出子集的声明按「不校验」处理（渐进增强）。 */
  config?: Record<string, unknown>;
  /** 插件资源配额与隔离参数 */
  limits?: {
    /** 生命周期方法（onLoad/onStart）超时（ms），默认 30000 */
    lifecycleTimeoutMs?: number;
    /** 单插件工具调用频率（次/分钟）；0 或缺省 = 不限制 */
    maxToolCallsPerMinute?: number;
    /** 单插件工具并发上限；0 或缺省 = 不限制 */
    maxConcurrentToolCalls?: number;
    /** 插件私有存储总字节上限；0/缺省 = 不限制 */
    maxStorageBytes?: number;
    /** 插件私有存储文件数上限；0/缺省 = 不限制 */
    maxStorageFiles?: number;
    /** 连续失败次数阈值，超过后自动进入熔断态（默认 3，0 = 不熔断） */
    circuitBreakerThreshold?: number;
    /** 熔断态持续时间（ms），过后自动重试（默认 60000） */
    circuitBreakerResetMs?: number;
  };
  /** 执行边界：缺省 = 宿主进程内加载（兼容既有插件）。
   *  process = 独立子进程执行，仅支持 tool 能力；用于高风险或易崩溃的工具插件。 */
  execution?: {
    mode: 'process';
    /** 子进程 V8 堆上限（MB），默认 256。 */
    memoryMb?: number;
    /** 单次工具调用超时（ms），默认 30000；超时后终止子进程。 */
    timeoutMs?: number;
  };
  /** 卸载时对插件私有存储（ctx.storage）的处理：
   *  keep 保留（默认）/ archive 归档到 <data>/archive/<id>-<ts>/ / purge 清除 */
  cleanup?: 'keep' | 'archive' | 'purge';
  /** 前端页面贡献：声明一个顶层导航项 → 前端自动生成标签页（见 NavDef）。
   *  「前端是插件的一部分」由此从口号变成机制：前端不再为每个插件写组件与分支。 */
  nav?: NavDef;
  /** 插件 API 响应契约：键为相对路由（如 GET /panel），值为 JSON Schema 子集。 */
  api?: { responses?: Record<string, Record<string, unknown>> };
  /** v3 task-facing capability groups. These describe discoverability; tools still enforce permissions. */
  capabilityIndex?: CapabilityDescriptor[];
}
export type ToolSideEffect = 'none' | 'read' | 'write' | 'external' | 'irreversible';
export interface CapabilityDescriptor {
  id: string;
  name: string;
  description: string;
  tools: string[];
  /** Explicit arbitration priority for providers of the same capability id. */
  priority?: number;
  aliases?: string[];
  inputs?: string[];
  outputs?: string[];
  risk?: 'low' | 'medium' | 'high';
  sideEffect?: ToolSideEffect;
  examples?: string[];
}
export interface CapabilityConflict {
  capabilityId: string;
  shadowedBy: string;
  reason?: 'priority' | 'task_fit' | 'version' | 'plugin_id';
  candidates?: { pluginId: string; priority: number; version?: string }[];
}

export interface CapabilityResolution {
  selected: string[];
  tools: string[];
  reason: string;
  conflicts: CapabilityConflict[];
}

export interface RuleDescriptor {
  id: string;
  label: string;
  source: 'runtime' | 'user' | 'project' | 'skill' | 'plugin' | 'example';
  scope: 'runtime' | 'workspace' | 'run';
  priority: number;
  trust: 'core' | 'user' | 'reference';
  contentHash: string;
  active: boolean;
}

export interface RuleResolution {
  schemaVersion: 1;
  applied: RuleDescriptor[];
  ignored: RuleDescriptor[];
  conflicts: { left: string; right: string; reason: string; winner: string }[];
}

/** 用户可见的插件加载诊断；不包含源码、参数或凭据。 */
export interface PluginDiagnostic {
  id: string;
  kind: 'conflict' | 'load' | 'dependency' | 'rollback';
  message: string;
  suggestion?: string;
}

/**
 * 前端页面贡献（声明式）——插件在前端拥有自己的一页，而不需要前端为它写代码。
 *
 * 两种渲染模式对应两种真实形态，由插件自己选择：
 *  - mode:'iframe' → 插件提供完整 HTML 页面（page）：脚本与交互完整保真，
 *    适合看板/工作台这类富交互应用；
 *  - mode:'panel'  → 插件返回 { title, html } 片段（panel）：前端净化后内联渲染，
 *    适合纯展示或轻交互。
 * status 供「需要在页头展示后端实时状态」的插件使用（如工作台桥接状态）。
 */
export interface NavDef {
  /** 标签文字（前端顶栏显示） */
  label: string;
  /** 图标名（前端内置图标表；未知名回落通用图标——不阻断插件贡献页面） */
  icon?: string;
  /** 排序权重（大者靠前，默认 0）。内置标签页占位：chat=100 / files=60 / plugins=40 / stats=20 */
  order?: number;
  mode: 'iframe' | 'panel' | 'module';
  /** mode:'iframe'：完整页面路径（挂载内相对路径，如 '/page'）；缺省 '/page' */
  page?: string;
  /** mode:'panel'：面板片段路径；缺省 '/panel' */
  panel?: string;
  /** mode:'module'：前端模块入口（插件目录 `ui/` 子目录内的相对路径，如 'index.js'）。
   *  由内核经 /api/plugins/<id>/ui/* 托管，宿主注入 React 与能力接口后挂载——
   *  与宿主同源同 realm，无沙箱，仅适用于受信任插件（不可信来源请用 iframe 模式）。 */
  module?: string;
  /** 可选：页头状态轮询端点（返回 JSON，取 text 字段显示）；相对挂载根，如 '/bridge' */
  status?: string;
  /** status 轮询间隔（毫秒，默认 6000；0 = 不轮询） */
  statusIntervalMs?: number;
}

export interface Plugin {
  id: string;
  name: string;
  version: string;
  onLoad?(ctx: PluginContext): void | Promise<void>; // 注册能力
  onStart?(ctx: PluginContext): void | Promise<void>; // 启动
  onStop?(ctx: PluginContext): void | Promise<void>; // 热停
  onUnload?(ctx: PluginContext): void | Promise<void>; // 卸载
}

/** 常用路径投影（Kernel 构造时按 dataDir 覆盖解析；插件持久化文件应写 ctx.paths.data，
 *  而不是源码树——AGENT_DATA_DIR/多实例/测试隔离才不互相污染） */
export interface PathsLike {
  root: string;
  data: string;
  traces: string;
  configFile: string;
  dbFile: string;
  cacheFile: string;
}

/** 内核最小接口（插件可见范围）：禁止插件触及内核内部实现 */
export interface KernelLike {
  rootDir: string;
  paths: PathsLike;
  config: ConfigLike;
  trace: TraceLike;
  cache: CacheLike;
  /** 认知资源管理（harness 管，不是 LLM 自觉）：重工具配额 + 任务画像 */
  budget: {
    subagentQuota(): { allowed: boolean; remaining: number; reason?: string };
    consumeSubagent(): void;
    /** 原子配额消耗（check-and-consume 一步完成，消 TOCTOU）：per-session 池 + 进程级总上限。
     *  refund 用于撤销本次记账（B2：委派前置校验失败时不能白扣额度）。 */
    consumeSubagentQuota(sessionId: string): { allowed: boolean; remaining: number; refund?: () => void };
    /** 跨单代理、审查和并行批次共享预留活动子任务槽位；返回 release 或容量不足。 */
    reserveSubagentSlots(count: number): (() => void) | undefined;
    recordTask(record: { type: string; turns: number; cost: number; failed: boolean; ts: number }): void;
    taskProfile(): { type: string; count: number; avgTurns: number; avgCost: number; failRate: number }[];
  };
  plugins: {
    capabilities<T extends Capability['kind']>(kind: T): Extract<Capability, { kind: T }>[];
    /** 实际暴露给 Agent 的工具集（已做同名冲突消解） */
    tools(): ToolDef[];
    /** 生命周期管理（dynamic capability loading）：按需激活/停用插件 */
    enable(id: string): Promise<void>;
    disable(id: string): Promise<void>;
    /** 清单投影。watched=false 表示该插件不在目录监听范围内（core/ 内置插件），
     *  源码改动需 reload/重启才生效——UI 据此如实标注，不给所有插件一律打「热重载」。 */
    list(): { manifest: PluginManifest; state: string; error?: string; watched?: boolean }[];
    /** 服务共效应解析（非插件消费方用，如 server 层）：key = 'service:<id>' 或自定义提供键 */
    resolveService(
      key: string,
      consumer?: string,
    ): unknown | undefined /** 服务解析的可观测形式：返回提供者身份与服务实例，并写入 service_call Trace。 */;
    resolveTraced(key: string, consumer?: string): { provider: string; value: unknown } | undefined;
    /** v3 依赖驱动智能重载：仅重载依赖签名变化的插件，返回实际重载的 id 列表 */
    reloadChanged(): Promise<string[]>;
    /** v3 当前依赖事实版本（可观测：判断是否发生过依赖上下文变化） */
    getDependencyVersion(): number;
    /** v3.1 环境变量变更登记：.env 变更后调用——
     *  bump 指定 key（不传则全部已知 env 依赖）的版本并通知 watchEnv 订阅者，
     *  使 reloadChanged 对声明了该 env 依赖的插件生效（智能重载的 env 维度）。 */
    bumpEnv(names?: string[]): void;
  };
  /** 租户存储配额（server 注入；未配置时不做配额限制） */
  tenantQuota?: {
    assertWritable(tenantId: string, additionalBytes: number): void;
    assertToolCall(tenantId: string): void;
    invalidate(tenantId: string): void;
  };
}

/** 插件运行时上下文：插件与内核通信的唯一句柄
 *  时空可组合性契约（借鉴 Cordis）：插件通过 ctx 做的一切都会留下逆元，
 *  卸载时按 LIFO 自动完全恢复——清理正确性由运行时保证，而非作者勤勉。 */
/**
 * 插件可见的事件门面：只出不进。
 *
 * 订阅必须走 `ctx.on`（自动退订、进入 EffectScope）；`on / once / onPhase` 一律不暴露——
 * 裸监听会绕过逆元栈、卸载后残留，是「结构性可逆」承诺唯一的破口。
 * 发射侧无需回收，故原样透传。
 */
export interface PluginBus {
  emit(e: Event): void;
  emitAsync(e: Event): Promise<void>;
  /** v3 五语义派发：短路 / 并发 / 洋葱中间件 */
  serial<T = unknown>(e: Event<T>): Promise<T | boolean | null | undefined>;
  bail<T = unknown>(e: Event<T>): T | boolean | null | undefined;
  parallel(e: Event): Promise<void>;
  waterfall<T = unknown>(type: string, ...args: unknown[]): Promise<T>;
}

export interface PluginContext {
  /** Resources registered here are disposed with this plugin instance. */
  resources?: {
    defer(dispose: () => void | Promise<void>): () => void;
    timeout(callback: () => void, milliseconds: number): () => void;
    interval(callback: () => void, milliseconds: number): () => void;
  };
  pluginId: string;
  kernel: KernelLike;
  bus: PluginBus;
  config: ConfigLike;
  trace: TraceLike;
  cache: CacheLike;
  /** 常用路径投影（Kernel 按 dataDir 覆盖解析）：插件持久化文件写 paths.data */
  paths: PathsLike;
  /** 注册能力。返回 unregister：可单独撤销；未手动撤销时卸载自动回收（可逆效应） */
  register(cap: Capability): () => void;
  /** 事件订阅（自动退订：卸载时自动取消，杜绝监听器泄漏——旧 API ctx.bus.on 的替代） */
  on(event: string, listener: EventListener, priority?: number): () => void;
  /** 提供服务绑定（可逆效应：卸载时自动撤回并通知依赖方停用）。
   *  priority 为「接管」语义：同一键可有多个提供者并存，优先级最高者生效；
   *  生效者卸载时自动回退到次高者（或内核内置默认）——换实现无需先停旧的。
   *  同优先级先提供者胜（不被后到者静默顶掉）。缺省 0。 */
  provide(key: string, value: unknown, priority?: number): () => void;
  /** 反应性依赖注入（coeffect）：解析 key 当前绑定并订阅变化。
   *  依赖方在提供者激活/停用/替换时收到通知——"依赖不可用则保持等待，出现即激活"。 */
  inject(key: string, onChange?: (value: unknown | undefined) => void): { value: unknown | undefined; stop: () => void };
  /** 能力集反应性订阅：某类能力集合变化时回调（如 persona 集变化 → 自动重装系统提示词） */
  onCapabilities(kind: Capability['kind'], cb: () => void): () => void;
  /** 声明式配置对账：配置键变化时回调（自动退订；替代手写 config.changed 监听） */
  watchConfig(key: string, cb: (value: unknown) => void): () => void;
  /** v3 上下文配置合并（intercept 思想）：在 override 链之上读取配置——
   *  某键先查本上下文 overrides（最内层优先），再落回全局 config。
   *  overrides 以 effect 逆元注册，插件卸载/手动调用返回的 dispose 时自动撤销。 */
  configWith(overrides: Record<string, unknown>): () => void;
  /** v3.1 环境变量依赖声明：登记「本插件运行依赖的 env 事实」。
   *  - 依赖签名分量：.env 变更（bumpEnv）→ 本插件参与 reloadChanged 重载；
   *  - 可选 cb：.env 变更时立即收到新值（无需等 reload）；
   *  - 约定：插件必须在 onLoad/onStart 函数体内读取 env（不做模块顶层常量），
   *    否则 reload 命中 ESM 模块缓存后新值仍不生效。 */
  watchEnv(name: string, cb?: (value: string | undefined) => void): () => void;
  /** 原始可逆效应：执行 callback 并登记逆元（跨系统边界操作由调用方自备补偿） */
  effect<T>(callback: () => T | Promise<T>, makeInverse: (value: T) => () => void | Promise<void>): Promise<void>;
  /** 插件私有存储：持久化数据只写这里（内核创建该目录，卸载时按 manifest.cleanup 处理） */
  storage: PluginStorage;
  /** 用途隔离的凭据加密：有主密钥时 encrypt/decrypt 生效，否则明文兜底（可用性通过 available() 判断） */
  secrets: SecretBox;
  /** 界外发射台账：文件/HTTP/DB/子进程等不可逆动作登记在此，卸载时可枚举「它动过什么」 */
  outbound: { record(rec: OutboundRecord): void };
  logger: Logger;
}

/**
 * 插件私有存储。目录 = <data>/plugins/<pluginId>，插件独占。
 * 写入不受沙箱限制（沙箱管的是 Agent 的文件工具），但目录位置固定——卸载时能被统一处理。
 */
export interface PluginStorage {
  /** 插件专属目录（内核在首次访问时创建） */
  readonly dir: string;
  /** 读取文本文件；不存在返回 null */
  read(name: string): string | null;
  /** 写入文本文件（目录自动创建；name 只取文件名，防目录穿越） */
  write(name: string, content: string): void;
  /** 列出目录内的文件名 */
  list(): string[];
  /** 删除文件 */
  remove(name: string): void;
}

/** 界外发射记录：EffectScope 管不了的部分（跨出进程独占边界），至少让它可见 */
export interface OutboundRecord {
  /** 发射类型 */
  kind: 'file' | 'http' | 'db' | 'proc';
  /** 人可读描述：路径 / URL / 表名 / 命令行 */
  detail: string;
  /** 是否可由插件自行补偿（有对应回退动作时为 true） */
  compensable?: boolean;
}

export interface EventBusLike {
  on(event: string, listener: EventListener, priority?: number): () => void;
  emit(e: Event): void;
  emitAsync(e: Event): Promise<void>;
  /** v3 五语义派发：短路 / 并发 / 洋葱中间件（详见 kernel/bus.ts） */
  serial<T = unknown>(e: Event<T>): Promise<T | boolean | null | undefined>;
  bail<T = unknown>(e: Event<T>): T | boolean | null | undefined;
  parallel(e: Event): Promise<void>;
  waterfall<T = unknown>(type: string, ...args: unknown[]): Promise<T>;
  onPhase(
    pattern: string,
    phase: {
      before?: (value: unknown) => void;
      after?: (result: unknown, value: unknown) => void;
      rewrite?: (value: unknown) => unknown;
    },
    priority?: number,
  ): () => void;
}

export interface ConfigLike {
  get<T>(key: string, def?: T): T;
  set(key: string, value: unknown): void;
  /** 显式持久化写入（用于用户确认后的安装/配置变更）；不可用时退回 set。 */
  persist?(key: string, value: unknown): void;
  section(pluginId: string): Record<string, unknown>;
  /** 声明式配置对账：订阅配置键变化（支持 'a.b.*' 通配符），返回退订函数 */
  watch(pattern: string, cb: (key: string, value: unknown) => void): () => void;
}

export interface TraceLike {
  startStep(partial: TraceStepInit): StepHandle;
  stats(): TraceStats;
}

export interface CacheLike {
  l2Get(key: string): {
    hit: boolean;
    value?: unknown;
    meta?: { key: string; namespace: string; createdAt: number; ageMs: number; ttlRemainingMs: number; hits: number };
  };
  l2Set(key: string, value: unknown, ttlMs?: number, tenantId?: string): void;
  l2GetOrLoad?<T>(
    key: string,
    load: (signal: AbortSignal) => Promise<T>,
    opts?: { ttlMs?: number; tenantId?: string; signal?: AbortSignal },
  ): Promise<{
    hit: boolean;
    value: T;
    meta?: { key: string; namespace: string; createdAt: number; ageMs: number; ttlRemainingMs: number; hits: number };
  }>;
  l2Delete(key: string): void;
  /** 按命名空间批量失效（key 前缀 = parts[0]）：写操作后失效受影响工具的缓存，不误伤其他工具 */
  l2DeleteNamespace(ns: string): void;
  makeKey(parts: string[], scope?: { tenantId?: string }): string;
  setEmbeddingFn(fn: (text: string) => Promise<number[]>): void;
  /** L1 语义缓存：相同/近似问题命中直接返回缓存答案（跳过 LLM 调用）；
   *  promptKey 为 systemPrompt 指纹，人设/插件规则不同则隔离缓存空间；
   *  scope 为会话级隔离键（如 traceId）：传入时仅命中「该会话自产」的答案，
   *  全局答案对所有会话可见（纯问答产物），会话答案只对本会话可见（依赖工具观察的产物）。
   *  hitScope：命中条目的作用域，供命中学习回填沿用。 */
  l1Get(
    question: string,
    promptKey?: string,
    scope?: string,
    tenantId?: string,
  ): Promise<{
    hit: boolean;
    answer?: string;
    key?: string;
    hitScope?: string;
    meta?: {
      key: string;
      namespace: string;
      createdAt: number;
      ageMs: number;
      ttlRemainingMs: number;
      hits: number;
      promptKey: string;
      scope?: string;
      match: 'exact' | 'vector' | 'dice';
    };
  }>;
  l1Set(question: string, answer: string, promptKey?: string, scope?: string, tenantId?: string): Promise<void>;
  /** 失效指定会话的全部 L1 条目（会话级隔离键命中）：会话内写入文件成功后调用，
   *  使依赖旧观察的答案过期——同一问题应重新观察，而非复用陈旧事实 */
  l1InvalidateSession(sessionId: string): void;
  /** L3 前缀复用统计（估算口径）：记录本轮与上轮 LLM 调用公共前缀的 token 数 */
  recordPrefixRepeat(tokens: number): void;
  /** L3 真实命中统计：provider usage 确认的缓存命中/未命中 token（归一化后）
   *  ——真实命中率只能由 provider 说了算，本地估算不可替代 */
  recordProviderCacheHit(hitTokens: number, missTokens: number, meta?: CacheUsageMeta): void;
  /** 累计缓存节省成本（由命中方按 provider 价格估算报告） */
  recordSavedCost(cost: number): void;
  clear(): void;
  stats(): CacheStats;
}

export interface Logger {
  info(msg: string, meta?: unknown): void;
  warn(msg: string, meta?: unknown): void;
  error(msg: string, meta?: unknown): void;
  debug(msg: string, meta?: unknown): void;
}

// ============ 能力（插件注册的能力类型） ============

export type Capability =
  | { kind: 'tool'; tool: ToolDef }
  | { kind: 'listener'; event: string; listener: EventListener }
  | { kind: 'command'; command: CommandDef }
  | { kind: 'provider'; provider: ProviderDef }
  | { kind: 'service'; service: ServiceDef }
  | { kind: 'persona'; persona: PersonaDef }
  | { kind: 'context'; context: ContextDef }
  | { kind: 'role'; role: RoleDef }
  | { kind: 'api'; api: ApiDef };

/**
 * 角色能力（handoff 移交的目标）：角色 = 专业化分工的 systemPrompt + 工具集。
 * 任何插件可注册角色（万物皆插件：角色也是插件）。执行器识别 handoff_to 工具
 * 的返回 → 终止当前循环 → 会话记录新角色 → 后续对话由新角色接管（提示词/工具集
 * 热切换，无需重启）。角色注册表动态枚举进 handoff_to 工具参数。
 */
export interface RoleDef {
  id: string; // 如 main / planner（handoff_to 的 role 参数枚举值）
  name: string; // 显示名（前端/日志）
  description: string; // 角色职责说明（进 handoff_to 工具描述，LLM 据此决定移交对象）
  systemPrompt: string; // 角色主提示词（置于通用规则之前——系统提示词越靠前引导力越强）
  /** 角色可用工具集：all=全部（默认）；readonly=只读白名单（侦查/搜索/记忆，不改变世界） */
  tools?: 'all' | 'readonly';
}

/**
 * API 能力：插件向 Web 前端贡献 REST 端点（「前端是插件的一部分」的数据通道）。
 * 挂载到 /api/plugins/<pluginId>/<mount>/...，热重载后动态取当前实例（无需重启）。
 * 约定：提供 GET /panel 返回 { title, html } 时，前端插件详情页自动渲染为插件面板。
 */
export interface ApiDef {
  mount: string;
  /** server 层断言为 express 中间件 (req, res, next)；插件侧可用任意兼容签名 */
  router: (req: never, res: never, next?: never) => void;
  /** 插件自定义响应契约，按 `METHOD /relative-path` 登记。 */
  responses?: Record<string, Record<string, unknown>>;
}

/** 服务能力：插件对外暴露的实例（如 chat 服务），server 层通过 capability 获取，不依赖插件内部实现 */
export interface ServiceDef {
  id: string;
  instance: unknown;
}

// ============ Agent 执行循环（可替换的运行时缝） ============
//
// 第一性原理：执行循环是 agent 的「心脏」，但心脏的形态不该由内核垄断。
// 内核只提供循环所需的原语（事件总线/缓存/预算/审批/工具表），
// 循环本身由插件经 `service:runner` 提供——默认实现来自 core/chat（AgentRunner），
// 任何插件用 `ctx.provide(SERVICE_KEYS.runner, factory, priority > 0)` 即可整体替换它
// （如换成 ReAct / Reflexion / 纯规划-执行两段式 / 带验证器的循环），
// 且替换对顶层对话、子代理、并行三条路径同时生效（三者统一经 resolveRunner 取循环）。
//
// 契约形状定义在 kernel/loop.ts（此处只做转发，避免 types ↔ loop 循环依赖）。
export {
  SERVICE_KEYS,
  resolveRunnerFactory,
  makeRunner,
} from './loop';
export type {
  AgentEvent,
  AgentHookCtx,
  AgentLoop,
  RunOptions,
  RunnerFactory,
} from './loop';
/** 人设能力：插件向 LLM 贡献的系统提示词片段（随插件加载/卸载自动增减） */
export interface PersonaDef {
  id: string;
  name: string;
  description: string;
  content: string; // 提示词片段（自然语言规则）
  priority?: number; // 排序，大者在前（默认 0）
  /** 层级：'user' = 用户规则（与 DB 人设同层渲染，不加「插件规则」前缀）；缺省 'plugin' */
  tier?: 'plugin' | 'user';
  /** 可选激活条件；缺省 = 始终注入，保持旧插件语义不变 */
  activation?: { tools?: string[]; toolPrefixes?: string[]; keywords?: string[] };
}
// ---------- 工具 ----------

export interface ToolDef {
  /** Discovery hints never grant execution permissions. */
  discovery?: {
    initial?: boolean;
    onDemand?: boolean;
    keywords?: string[];
    pluginId?: string;
    pluginVersion?: string;
    capabilities?: CapabilityDescriptor[];
  };
  /** Composite handlers orchestrate through ToolContext.invoke; leaf calls own physical leases. */
  invokesTools?: boolean;
  version: string;
  permissions: ToolPermission[];
  group?: 'read' | 'write' | 'shell' | 'network' | 'delegate' | 'admin';
  delegates?: boolean;
  name: string;
  description: string; // 给 LLM 看的能力说明
  /** 给模型看的最小调用示例（建议 ≤40 字，含必填参数）；manage_tools search 默认返回，缺省由必填参数生成。 */
  usage?: string;
  /** 归一化模型常见的参数别名（如 target_file→path）；只改请求参数，不放宽 schema/权限校验。 */
  normalizeArgs?(args: Record<string, unknown>): Record<string, unknown>;
  parameters: Record<string, unknown>; // JSONSchema
  /** 风险等级：high 的工具默认需要审批（harness 可在审批策略中自动挂起） */
  risk?: 'low' | 'medium' | 'high';
  /** 成本提示（注入 LLM：管理"认知资源"——简单问题不召唤重工具） */
  costHint?: 'low' | 'medium' | 'high';
  /** 明确要求审批（与 needsApproval 运行时返回值互补：声明式 vs 运行时） */
  approval?: boolean;
  /** 动态审批判定：由执行器在调用 handler 之前评估（与 approval 一样不信任工具自觉），
   *  用于「同一工具按参数区分风险」——如 powershell 只读命令免审批、写入命令仍需审批。
   *  存在时以本函数结论为准（覆盖 approval 声明）；抛异常按需要审批处理（fail-closed）。 */
  assessApproval?(args: unknown, ctx: ToolContext): { needsApproval: boolean; reason: string };
  /** 使用限制（如文件大小/并发/频率），注入 LLM 减少幻觉 */
  limits?: string;
  /** 输出格式描述：返回结构的显式说明（减少"靠猜/试错"型幻觉），注入 LLM */
  output?: string;
  /** 独立超时（毫秒）：重工具（如 run_subagent 内部多轮）需要比默认 30s 更长的执行窗口 */
  timeoutMs?: number;
  executionTimeoutMs?(args: unknown): number;
  /** 工具副作用契约：仅幂等工具允许执行器对瞬时失败自动重试。默认不重试。 */
  idempotent?: boolean;
  /** 副作用分类：read/none 不进入恢复账本（恢复时重新观察）；write/external/irreversible 进入账本。 */
  sideEffect: ToolSideEffect;
  /** 按参数细化副作用。未声明或判定异常时回退到保守的静态 sideEffect。 */
  classifySideEffect?(args: unknown): ToolSideEffect;
  /** 内容信任来源：untrusted（网页/文档/MCP/浏览器）会在执行后做提示注入与敏感信息扫描。 */
  contentTrust?: 'trusted' | 'untrusted';
  retry?: { maxAttempts?: number; backoffMs?: number };
  /** 输出格式的机器校验（JSONSchema 子集）：工具执行后对 result.data 做结构校验。
   *  校验失败不阻断（LLM 可拿到原始结果自我修正），但回填内容会附【输出校验】标注，
   *  且校验事件入 Trace——"成败机器可判"从工具返回值延伸到输出结构。 */
  outputSchema: Record<string, unknown>;
  handler(args: unknown, ctx: ToolContext): Promise<ToolResult>;
}

export type ToolPermission = 'workspace.read' | 'workspace.write' | 'network' | 'process' | 'delegate' | 'admin';
export type ToolDefV2 = ToolDef & Required<Pick<ToolDef, 'version' | 'permissions' | 'sideEffect' | 'outputSchema'>>;

/** Context Provider：插件不只是 tool provider，也可以是 context provider。
 *  按需向 LLM 注入上下文（区别于无脑塞进 system prompt）：
 *  harness 在每轮 LLM 调用前收集全部 context 能力，按 weight 排序注入，
 *  受总预算（contextMaxTokens）约束；contentFn 可依据当前任务动态返回内容。 */
export interface ContextDef {
  id: string;
  description: string; // 给人类/harness 看（registry 可查）
  /** 注入优先级（越大越靠前，默认 0） */
  weight?: number;
  /** 单次注入的独立 token 上限（缺省只受全局 context provider 预算约束） */
  maxTokens?: number;
  /** 动态内容：返回 null/空串则不注入（按任务按需出现） */
  contentFn(ctx: {
    history: LLMMessage[];
    systemPrompt: string;
    scratchpad: Record<string, unknown>;
    sessionId?: string;
    tenantId?: string;
    sandboxRoot?: string;
  }): string | ContextContribution | null;
}

export interface ContextContribution {
  content: string;
  /** 来源标识（如 memory / skills），供 Trace 解释“谁喂了什么” */
  source?: string;
  confidence?: number;
}

export interface ToolResult {
  failure?: import('./run').ToolFailure;
  truncated?: boolean;
  resultRef?: string;
  ok: boolean;
  data?: unknown; // 成功时返回给 LLM 的结构化结果
  error?: string; // 失败原因（会原样回给 LLM）
  view?: unknown;
  /** 可供任务验收或 UI 复核的观察证据；不替代 data。 */
  evidence?: ToolEvidence[];
  /** 外部内容安全警告：只标注，不替代审批或权限判定。 */
  warnings?: ToolWarning[];
  cacheable?: boolean; // 是否允许 L2 缓存（默认 true）
  needsApproval?: boolean; // 需用户审批（执行器级挂起，不可绕过）
  approvalSummary?: string; // 审批卡片摘要（needsApproval 时必填）
  /** 审批/治理类拦截标记：本次"失败"是用户拒绝/策略拦截，不是工具或执行错误——
   *  memory 插件据此不把"用户拒绝"记为失败教训（拒绝是合法终态，不是教训） */
  governed?: boolean;
  /** 角色移交（handoff）：工具返回此字段 → 执行器立即终止本轮循环并移交会话控制权。
   *  由 handoff_to 工具使用——角色 id 必须存在于角色注册表。 */
  handoff?: { role: string; objective: string };
}

export interface ToolEvidence {
  artifact?: boolean;
  kind: 'file' | 'url' | 'command' | 'state' | 'content' | 'custom';
  label: string;
  ref?: string;
  value?: unknown;
}

export interface ToolWarning {
  kind: 'prompt-injection' | 'sensitive-data';
  severity: 'low' | 'medium' | 'high';
  label: string;
  /** 已脱敏的匹配预览，可直接进入日志/UI */
  preview: string;
}

export interface ToolContext {
  /** Invoke an authorized tool through the host executor, never its raw handler. */
  invoke?: (name: string, args: unknown, signal?: AbortSignal) => Promise<ToolResult>;
  /** 将交互事件（如 card_required）写入当前 Run 事件流；无宿主桥接时缺省不发射。 */
  emitEvent?: (event: import('./loop').AgentEvent) => void;
  runSignal?: AbortSignal;
  delegate?: (request: import('./run').ChildRunRequest, signal?: AbortSignal) => Promise<import('./run').ChildRunResult>;
  results?: Pick<import('./tool-journal').ToolExecutionJournal, 'read' | 'latest' | 'recent'>;
  runId?: string;
  parentRunId?: string;
  authorization?: import('./run').RunAuthorization;
  remainingBudget?: number;
  traceId?: string;
  turn: number;
  /** 当前会话 ID（server 层透传）：工具可据此把状态挂到具体会话（如 todo 插件的会话级 to do list） */
  sessionId?: string;
  /** 当前租户：L2 缓存键必须纳入租户，避免跨租户复用工具观察。缺省视为 default。 */
  tenantId?: string;
  /** 当前 principal 角色：缺省按本机管理员处理；member/readonly 受全局能力门限制。 */
  principal?: { role: 'admin' | 'member' | 'readonly' };
  /** 当前工具调用的 Trace 步骤 id：子任务（子代理/并行）用它挂 parentId，形成 span 树 */
  stepId?: string;
  sandboxRoot: string; // 文件类工具的安全边界
  /** 租户存储配额：写入类工具在落盘前调用；未注入时视为不限制 */
  quota?: { assertWritable(additionalBytes: number): void; assertToolCall?(): void; invalidate?(): void };
  signal?: AbortSignal;
  cache: CacheLike; // 工具自管理时效性缓存（L2）
  trace: TraceLike; // 工具可自行记录 cache_hit 等步骤
  approved?: boolean; // 已通过用户审批（审批后重试时置 true）
  approvalId?: string; // 本次审批 ID
  /** 用户策略规则（rules 插件 allow）显式放行本次调用：等价于"已获授权但没有审批卡"。
   *  高危工具的 handler 侧纵深防御（A8）据此区分「策略放行」与「绕过审批门」——
   *  前者照常执行并留痕，后者一律拒绝。 */
  policyApproved?: boolean;
  /** 本次 run 实际使用的模型与 provider id（能力路由据此判断"要不要借道多模态模型"） */
  model?: string;
  providerId?: string;
}

export interface CommandDef {
  name: string;
  description: string;
  timeoutMs?: number;
  handler(args: string[], context?: { signal?: AbortSignal }): Promise<string> | string;
}

// ---------- LLM Provider（v1 内置 OpenAI 兼容，预留多实现） ----------
/** 运行时模型能力（由 models 表 + modelCatalog 推断合并而来，选路与预算的事实源） */
export interface ModelCapability extends CacheCapabilityOverride {
  modelId: string;
  contextWindow: number;
  maxOutput: number;
  vision: boolean;
  tools: boolean;
  reasoning: boolean;
  priceIn: number;
  priceOut: number;
  enabled: boolean;
  /** pulled | inferred | manual */
  source: string;
  /** 可选运行画像：用于路由解释与排序，不影响未登记模型兼容性。 */
  latencyMs?: number;
  privacyTier?: 'local' | 'trusted' | 'external';
  riskLevel?: 'low' | 'medium' | 'high';
}

export interface ProviderDef {
  id: string; // 如 deepseek
  label: string; // 显示名
  defaultModel: string;
  /** 协议族：openai | anthropic | ollama（缺省按 openai 兼容处理） */
  protocol?: string;
  /** 该 Provider 已知模型及能力（含默认模型） */
  models?: ModelCapability[];
  /** 适配器级协议能力；模型级能力见 models。 */
  capabilities?: ProviderCapabilities;
  /** 可选 Provider 原生 tokenizer；缺失时回退 kernel 的确定性估算器。 */
  tokenizer?: TokenizerAdapter;
  priceSource?: 'configured' | 'catalog' | 'unknown';
  outputLimitGuaranteed?: boolean;
  /** 适配器是否支持 tool_choice:'none'（为 true 时最后一轮保留 tools 以稳住前缀缓存）。 */
  toolChoiceNone?: boolean;
  inputTokenUpperBound?: (messages: LLMMessage[], options: ChatOptions) => number;
  prices?: { in: number; out: number }; // USD / 百万 token，用于成本核算
  chat(messages: LLMMessage[], opts: ChatOptions): AsyncIterable<LLMChunk>;
}

export interface ProviderCapabilities {
  streaming: boolean;
  toolCalls: boolean;
  structuredOutput: boolean;
  vision: boolean;
  cancellation: boolean;
}

export type ResponseFormat =
  | { type: 'json_object' }
  | {
      type: 'json_schema';
      name: string;
      schema: Record<string, unknown>;
      strict?: boolean;
    };

// ============ LLM ============

export type LLMRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string }; // arguments 为 JSON 字符串
}

export interface LLMMessage {
  context?: import('./context').ContextItem;
  role: LLMRole;
  content: string | null;
  /** 多模态：data URL 图片列表（如 data:image/png;base64,…）。
   *  仅在本次请求体里生效：不入库、不进 compact/回放的文本序列（发送序列仍是纯文本）。 */
  images?: string[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export type LLMChunk =
  | { type: 'delta'; text: string }
  | { type: 'reasoning'; text: string } // 推理模型思考过程（如 deepseek reasoning_content）
  | { type: 'tool_call'; toolCall: ToolCall }
  | {
      type: 'usage';
      estimated?: boolean;
      incomplete?: boolean;
      input: number; // 总输入 token（含缓存命中部分）
      output: number;
      /** 本次请求中 provider 前缀缓存真实命中的输入 token（归一化各厂商字段）：
       *  DeepSeek prompt_cache_hit_tokens / OpenAI·智谱 prompt_tokens_details.cached_tokens /
       *  Anthropic cache_read_input_tokens。无该字段（provider 不支持）时为 undefined。 */
      cachedInput?: number;
      /** 本次请求中未命中缓存的输入 token（真实命中率 = cachedInput/(cachedInput+missInput)） */
      missInput?: number;
      /** Provider 明确报告的缓存写入 token。该值不计入 input 增量，但参与写入成本核算。 */
      cacheWrite?: number;
      /** 按 TTL 拆分的缓存写入 token（Anthropic 5m/1h、GPT-5.6+ 30m/12h 等）。 */
      cacheWriteByTtl?: CacheWriteByTtl;
      /** provider 是否返回了缓存字段：reported 表示哪怕是 0 命中也要进入真实统计分母。 */
      cacheFeedback?: CacheFeedback;
    }
  | { type: 'model'; model: string }
  | { type: 'done'; reason?: import('./model-response').FinishReason; rawReason?: string; toolCallsTruncated?: boolean };

export interface ChatOptions {
  model: string;
  tools?: ToolDef[]; // 传给 LLM 的工具定义
  signal?: AbortSignal;
  maxTokens?: number;
  temperature?: number;
  /** OpenAI 兼容推理模型的可选推理强度；不支持的适配器忽略。 */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
  /** 请求 Provider 返回结构化 JSON；不支持该能力的适配器可忽略。 */
  responseFormat?: ResponseFormat;
  /** 最后一轮禁用工具时仍保留 tools 数组（不破坏前缀缓存），由适配器转 tool_choice。 */
  toolChoice?: 'auto' | 'none';
  /** 缓存请求计划（由 agent/cache policy 生成；缺省时适配器按 profile 自动生成）。 */
  cachePlan?: ChatCachePlan;
  settleUsage?: (usage: import('./cache-types').CacheUsageInput) => import('./cache-types').CacheUsageSettlement | undefined;
}
// ============ Trace ============

export type StepType = 'llm_call' | 'tool_call' | 'cache_hit' | 'user_msg' | 'system' | 'service_call';

export type StepStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface TraceStepInit {
  traceId: string;
  /** 可选会话维度，供跨重启归档查询与分页使用。 */
  sessionId?: string;
  /** 可选插件维度，供跨重启归档查询与分页使用。 */
  pluginId?: string;
  turn: number;
  /** 同一逻辑调用的尝试序号：首次为 0，重试/故障转移递增。旧归档可缺省。 */
  attempt?: number;
  type: StepType;
  name?: string;
  inputSummary?: string;
  cacheLayer?: 'L1' | 'L2' | 'L3';
  cacheKey?: string;
  /** 父步骤 id（span 树）：子代理/并行等子任务的步骤挂到调用方工具步骤下，
   *  跨 traceId 也能从父轨迹下钻到子轨迹（OpenAI tracing 的 span 层级） */
  parentId?: string;
  /** 工具调用事实：版本与声明的副作用，用于审计实际执行契约。 */
  toolVersion?: string;
  sideEffect?: ToolDef['sideEffect'];
}
export interface TraceStep extends TraceStepInit, TraceCacheMeta {
  id: string;
  status: StepStatus;
  ts: number; // 开始时间
  endTs?: number;
  durationMs?: number;
  outputSummary?: string;
  tokensIn?: number;
  tokensOut?: number;
  /** 本次 LLM 调用中 provider 前缀缓存真实命中的输入 token（usage 归一化后） */
  tokensCached?: number;
  cost?: number;
  error?: string;
  /** 统一错误分类与稳定码，便于重试审计和故障聚合 */
  errorCategory?: 'transient' | 'auth' | 'parameter' | 'business' | 'aborted' | 'unknown';
  errorCode?: string;
  retryable?: boolean;
  retryDelayMs?: number;
  sideEffectOutcome?: 'none' | 'not_started' | 'applied' | 'unknown';
}

export interface StepHandle {
  /** 本步骤的 id（span 树）：子任务（子代理/并行）用它挂 parentId 下钻 */
  id: string;
  /** 正常收尾：补充输出摘要/用量/成本 */
  finish(extra?: Partial<TraceStep>): void;
  /** 失败收尾 */
  fail(error: string, extra?: Partial<TraceStep>): void;
  /** 取消收尾 */
  cancel(extra?: Partial<TraceStep>): void;
}

export interface TraceStats {
  steps: number;
  llmCalls: number;
  toolCalls: number;
  cacheHits: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalCost: number;
  /** JSONL 异步落盘失败次数（不再静默：首次失败 console.warn，此处累计可观测） */
  writeFailures: number;
}

/** 一次 run（用户一条消息到终态）的收尾摘要：自进化与统计的唯一事实源 */
export interface AgentRunSummary {
  traceId: string;
  sessionId?: string;
  tenantId?: string;
  model: string;
  outcome: 'answered' | 'cached' | 'handoff' | 'budget-hit' | 'max-turns' | 'failed';
  /** 触发本次 run 的用户原话 */
  question: string;
  /** 终态答案（可能为空，如 budget-hit） */
  answer: string;
  turns: number;
  cost: number;
  toolCalls: number;
  toolFailures: number;
  /** 各工具失败次数（自进化据此识别"高失败率环节"） */
  failedTools: Record<string, number>;
  /** 被用户拒绝/策略拦截的次数（区别于真实错误，不算教训） */
  denied: number;
  ts: number;
}

// ============ 事件契约（类型化事件表，v3.2） ============

/** 内核事件契约：核心事件的 data 形状编译期可查（EventBus.emit/emitAsync 泛型 overload）。
 *  插件自定义事件仍可用 string 事件名（宽松 on/emit，兼容过渡）——
 *  声明在此的事件名 = 内核承诺的契约，data 字段错型即编译报错。 */
export interface KernelEvents {
  'plugin.registered': { id: string; name: string; version: string; provides?: string[] };
  'plugin.loaded': { id: string; caps: string[]; provides: string[] };
  'plugin.started': { id: string };
  'plugin.stopped': { id: string };
  'plugin.unloaded': { id: string };
  'plugin.reloaded': { id: string; rollback?: boolean };
  'plugin.error': { id?: string; dir?: string; error: string; rollback?: boolean };
  /** effects = 本次回收的界内逆元数；outbound = 本生命周期登记的界外发射数（不可逆，仅供审计） */
  'plugin.reverted': { id: string; effects: number; outbound?: number };
  /** 插件登记了一次界外发射（文件/HTTP/DB/子进程） */
  'plugin.outbound': { id: string; kind: OutboundRecord['kind']; detail: string };
  /** 插件彻底卸载时对其私有存储执行的清理策略 */
  'plugin.cleanup': { id: string; strategy: 'keep' | 'archive' | 'purge'; dir: string; outbound: number };
  'plugin.capability': { pluginId: string; kind: string; name?: string };
  'service.provided': { key: string; pluginId: string; priority?: number };
  'service.withdrawn': { key: string; pluginId: string };
  /** 高优先级提供者接管了原本生效的绑定（可接管语义的可观测点） */
  'service.overridden': { key: string; pluginId: string; priority?: number };
  /** 低优先级候选登记（并存但未生效）——不惊动依赖方 */
  'service.declared': { key: string; pluginId: string; priority?: number };
  'kernel.started': { root: string; plugins: string[]; l1Cache: boolean };
  'kernel.stopped': Record<string, never>;
  'trace.step': TraceStep;
  'config.changed': { key: string; value: unknown };
  'security.authorization.denied': {
    subject: 'anonymous';
    capability: string;
    object: string;
    reason:
      | 'api-token-required'
      | 'api-token-invalid'
      | 'approval-token-required'
      | 'approval-token-invalid'
      | 'source-host-denied'
      | 'source-origin-denied';
  };
  'security.authorization.granted': {
    subject: 'api-token' | 'approval-token';
    capability: string;
    object: string;
  };
  'security.sse.connected': { subject: 'local-client'; capability: 'sse:events'; object: '/api/events' };
  'security.sse.disconnected': { subject: 'local-client'; capability: 'sse:events'; object: '/api/events' };
  /** 一次 run 进入终态（answered/cached/handoff/budget-hit/max-turns）：
   *  自进化（技能提案）、统计持久化、任务后回顾的唯一挂载点。插件只读不改。 */
  'agent.run.finished': AgentRunSummary;
}

// ============ 缓存 ============

export * from './cache-types';

// ============ 会话/消息（数据模型） ============
export interface Session {
  workspace?: string;
  /** 稳定的工作区/项目身份；workspace 是兼容的绝对路径（团队租户为其 .tenants 子目录） */
  workspaceId?: string;
  id: string;
  /** 会话所属租户（默认 default；单用户模式不改变现有行为） */
  tenantId?: string;
  title: string;
  model: string;
  provider: string;
  mode: string; // normal / plan / goal：会话级 Agent 模式
  /** 用户可见的 Agent 预设；缺省 standard。与 mode（计划/目标）正交。 */
  agentMode?: 'minimal' | 'standard' | 'full';
  planPending: number; // 计划模式进度：0 未提出 / 1 待确认 / 2 已确认
  /** 当前接管角色（handoff）：空 = 主代理（默认）；有值 = 该角色接管会话 */
  role?: string;
  archived: number; // 0/1 归档（会话管理）
  pinned: number; // 0/1 置顶标记（会话管理）
  createdAt: number;
  updatedAt: number;
  /** 列表派生字段（非 sessions 列）：最后一句"真正说出口的话"与其角色。
   *  排除带 tool_calls 的过程轮（那是内心旁白，不是发给对方的消息），
   *  供侧栏像微信一样显示摘要，而不是恒为「私聊」两个字的死文本。 */
  lastMsg?: string;
  lastRole?: 'user' | 'assistant';
}

export interface Message extends Omit<import('../contracts/api').Message, 'toolCalls'> {
  toolCalls?: ToolCall[];
}
