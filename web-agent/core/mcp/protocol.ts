/**
 * MCP 协议、配置与连接契约。
 *
 * 这是 core/mcp 的基础类型层：不依赖 stdio/http 传输，也不依赖插件运行时。
 * 连接实现、工具适配与运行时都从这里取类型，避免反向依赖 index.ts。
 */
import type { McpHealthSnapshot } from './health';
import type { McpToolPolicy, McpToolState } from './tool-policy';
import type { OAuthAuthConfig } from './oauth';

/**
 * MCP 协议版本——**单一事实源**（stdio 的 initialize 与 HTTP 的 Mcp-Protocol-Version
 * 头必须同值，否则同一份配置走不同传输会得到不同的协商结果）。
 * 取 2026-07-28：现行规范修订（stateless 化），与插件头部认定一致。
 * @see https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning
 */
export const MCP_PROTOCOL_VERSION = '2026-07-28';

// ============ 配置与状态 ============

export interface ServerCfg {
  type: 'stdio' | 'http';
  /** stdio：启动命令（如 npx / node / python） */
  command?: string;
  args?: string[];
  /** 显式传给 server 进程的变量（server 凭据的唯一正道，不受白名单限制） */
  env?: Record<string, string>;
  /**
   * 高风险逃生口：true = 把父进程**全部**环境变量透传给 stdio 子进程（旧行为）。
   * 仅在某个 server 确实依赖白名单外的变量时开启；默认 false（最小透传）。
   */
  inheritEnv?: boolean;
  /** http：stateless MCP 端点 URL */
  url?: string;
  /** 该 server 的全部工具是否要求用户审批。**默认 true**；显式 false = 关闭审批（风险自担） */
  approval?: boolean;
  /** http：显式放行本机/内网端点（等价于全局 AGENT_ALLOW_PRIVATE_URLS=1，但作用域只到本 server） */
  allowPrivate?: boolean;
  /** 单 server 每分钟最大工具调用数；0/缺省 = 不限制。 */
  maxCallsPerMinute?: number;
  /** 单 server 最大并发工具调用数；0/缺省 = 不限制。 */
  maxConcurrentCalls?: number;
  /** 是否允许只读且免审批的 MCP 工具参与并行调用批次（默认 true） */
  parallelReadOnly?: boolean;
  /** 可选：只注册这些远程工具名；缺省 = 注册 server 暴露的全部工具。 */
  tools?: string[];
  /**
   * 按远程工具名覆盖策略：enabled=false 不注册；approval 覆盖 server 级审批门。
   * 键为远程工具原始名，支持 `*` 作为其余工具默认值；精确工具名优先于 `*`。
   */
  toolPolicies?: Record<string, McpToolPolicy>;
  /** 单 server 熔断：连续失败达到阈值后冷却，冷却结束只放行一个探测请求。 */
  circuitBreaker?: {
    failureThreshold?: number;
    cooldownMs?: number;
  };
  /** http：附加请求头。值不得包含 CR/LF；协议头由客户端固定写入，配置不可覆盖。 */
  headers?: Record<string, string>;
  /** http：Bearer 或 OAuth 2.1 授权码 + PKCE。 */
  auth?: BearerAuthConfig | OAuthAuthConfig;
  /** resources/read 允许的 URI 列表；缺省为空表示不允许读取任何资源。 */
  resources?: string[];
  /** prompts/get 允许的 prompt 名称；缺省为空表示不允许读取任何 prompt。 */
  prompts?: string[];
  /** 持久连接异常断开时的自动重连策略（默认 auto=false，显式开启后生效）。 */
  reconnect?: {
    auto?: boolean;
    maxAttempts?: number;
    backoffMs?: number;
    maxBackoffMs?: number;
  };
}

export interface BearerAuthConfig {
  type: 'bearer';
  tokenEnv?: string;
  token?: string;
  /** 可选 refresh-token 流程：收到 401 时刷新一次并重试。 */
  refresh?: {
    tokenUrl: string;
    refreshTokenEnv: string;
    clientIdEnv?: string;
    clientSecretEnv?: string;
  };
}

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export interface McpResourceDef {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

export interface McpPromptDef {
  name: string;
  description?: string;
  arguments?: { name: string; description?: string; required?: boolean }[];
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

export interface McpCallResult {
  content?: { type?: string; text?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
}

export interface McpConnection {
  /** 已完成 initialize；列表变更通知可复用连接刷新，不必重启 server */
  initialized?: boolean;
  onListChanged?: () => void;
  samplingHandler?: (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
  rootsProvider?: () => { uri: string; name?: string }[];
  initialize(): Promise<void>;
  toolsList(): Promise<McpToolDef[]>;
  toolsCall(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult>;
  resourcesList?(): Promise<McpResourceDef[]>;
  resourcesRead?(uri: string): Promise<McpResourceContent[]>;
  promptsList?(): Promise<McpPromptDef[]>;
  promptsGet?(
    name: string,
    args: Record<string, string>,
  ): Promise<{ description?: string; messages?: { role?: string; content?: { type?: string; text?: string } }[] }>;
  close(): void;
}

export interface ServerStatus {
  state: 'connecting' | 'reconnecting' | 'connected' | 'error' | 'auth-required';
  tools: number;
  skippedTools?: number;
  /** 被工具级策略或 allowlist 禁用的工具数（并入 skippedTools 计数便于兼容）。 */
  disabledTools?: number;
  error?: string;
  health?: McpHealthSnapshot;
  /** 最近一次工具清单及策略判定；连接失败后仍可由 policies 看到静态配置。 */
  toolStates?: McpToolState[];
  policies?: Record<string, McpToolPolicy>;
  /** 连接诊断：尝试次数、耗时、最近失败/成功与自动重连记录。 */
  attempt?: number;
  consecutiveFailures?: number;
  reconnectAttempts?: number;
  lastAttemptAt?: number;
  connectedAt?: number;
  lastErrorAt?: number;
  lastReconnectAt?: number;
  lastDurationMs?: number;
}

/** pending 条目携带超时 timer：settle 即 clearTimeout（不再让 timer 滞留到触发时刻） */
export interface PendingEntry {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer?: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
}
