import type { Plugin } from '../../kernel/plugin-api';
import { McpRuntime } from './runtime';
import { createMcpAdminService } from './admin-center/mcp-admin-service';

/**
 * core/mcp/index.ts —— MCP 客户端插件入口。
 *
 * 传输、工具适配、运行时状态与管理工具已按职责拆分：
 *  - protocol/security/spawn/limits：协议、安全边界、Windows spawn、配额；
 *  - stdio-connection/http-connection：两种传输；
 *  - tool-adapter：MCP 工具 → 内核工具契约；
 *  - runtime：连接表、OAuth、采样、刷新、卸载清理；
 *  - admin/read-tools、admin/manage-tools：12 个 mcp_* 管理工具；
 *  - server-endpoint：可选 /api/plugins/mcp/rpc。
 *
 * 本文件只保留插件对象和兼容 re-export，避免外部 import 在拆分中失效。
 */
export { MCP_PROTOCOL_VERSION } from './protocol';
export type {
  BearerAuthConfig,
  McpCallResult,
  McpConnection,
  McpPromptDef,
  McpResourceContent,
  McpResourceDef,
  McpToolDef,
  PendingEntry,
  ServerCfg,
  ServerStatus,
} from './protocol';
export { McpCallLimiter } from './limits';
export {
  assertSafeMcpUrl,
  assessApprovalGate,
  buildHttpHeaders,
  buildSpawnEnv,
  isPrivateHostAddress,
  resolveSafeMcpTarget,
} from './security';
export { buildSpawnPlan, taskkillArgs } from './spawn';
export { HttpConnection } from './http-connection';
export { StdioConnection } from './stdio-connection';
export {
  filterMcpToolsByAllowlist,
  mcpToolMetadata,
  normalizeSamplingParams,
  sanitize,
  wrapMcpTool,
} from './tool-adapter';
export { McpRuntime } from './runtime';
export type { McpEntry, McpRuntimeHost, McpStatusSnapshot } from './runtime-types';

export default {
  id: 'mcp',
  name: 'MCP 客户端',
  version: '0.1.0',
  async onLoad(ctx) {
    const runtime = new McpRuntime(ctx);
    await runtime.start();
    const admin = createMcpAdminService({ config: ctx.config, storage: ctx.storage, runtime });
    ctx.provide('service:mcp-admin', admin);
    // ctx.provide 卸载只撤回绑定不会自动调用 value.dispose，显式挂到插件资源作用域确保停用时停掉监督器。
    ctx.resources?.defer(() => admin.dispose());
  },
} satisfies Plugin;
