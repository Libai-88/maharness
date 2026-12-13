import type { PluginContext } from '../../kernel/plugin-api';
import type { ToolContext } from '../../kernel/plugin-api';
import type { McpCircuitBreaker } from './health';
import type { McpCallLimiter } from './limits';
import type { McpOAuthClient } from './oauth';
import type { McpConnection, ServerCfg, ServerStatus } from './protocol';

export type McpEntry = [string, ServerCfg];

export type McpStatusSnapshot = Array<{ name: string; type: string } & Record<string, unknown>>;

/**
 * 管理工具只看运行时能力，不反向 import `runtime.ts`。
 * `PluginContext` 单独传给 admin 模块，避免把整个插件上下文塞进 host。
 */
export interface McpRuntimeHost {
  readonly servers: Record<string, ServerCfg> | undefined;
  statusSnapshot(): McpStatusSnapshot;
  entries(server?: string): McpEntry[];
  oauthEntries(server?: string): McpEntry[];
  connection(name: string): McpConnection | undefined;
  closeConnection(name: string): void;
  unregisterTools(name: string): void;
  setStatus(name: string, status: ServerStatus): void;
  adminDenied(tctx: ToolContext, action: string): string | null;
  guarded<T>(name: string, cfg: ServerCfg, fn: () => Promise<T>): Promise<T>;
  refresh(name: string, cfg: ServerCfg, reconnect?: boolean): Promise<number>;
  oauthClientFor(name: string, cfg: ServerCfg): McpOAuthClient | undefined;
  limiterFor(name: string, cfg: ServerCfg): McpCallLimiter | undefined;
  breakerFor(name: string, cfg: ServerCfg): McpCircuitBreaker;
  cleanupServer(name: string, cfg: ServerCfg, error: unknown): void;
  registryConfig(): { url: string; allowPrivate: boolean };
}

export type McpAdminContext = PluginContext;
