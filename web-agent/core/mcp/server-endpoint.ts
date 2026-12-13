import type { PluginContext, ToolDef } from '../../kernel/plugin-api';
import { handleMcpRpc } from './server';

/** 可选 MCP server JSON-RPC 端点；allowlist、Trace step、ToolContext 语义与拆分前一致。 */
export function registerServerEndpoint(ctx: PluginContext): void {
  const serverCfg = ctx.config.get<{ enabled?: boolean; tools?: string[] }>('mcp.server', {});
  if (!serverCfg.enabled) return;
  const allowlist = new Set(Array.isArray(serverCfg.tools) ? serverCfg.tools : []);
  ctx.register({
    kind: 'api',
    api: {
      mount: 'rpc',
      responses: { 'POST /': { type: 'object', required: ['jsonrpc'] } },
      router: createRpcRouter(ctx, allowlist),
    },
  });
  ctx.logger.info(`MCP server 端点已启用：/api/plugins/mcp/rpc（allowlist ${allowlist.size} 个工具）`);
}

function createRpcRouter(ctx: PluginContext, allowlist: Set<string>) {
  return (async (
    req: { method?: string; body?: unknown },
    res: {
      json: (value: unknown) => void;
      status: (code: number) => { json: (value: unknown) => void };
    },
  ) => {
    if (req.method && req.method !== 'POST') return res.status(405).json({ error: '仅支持 POST' });
    const tools = ctx.kernel.plugins.capabilities('tool').map((c) => c.tool);
    const response = await handleMcpRpc(req.body, {
      tools,
      allowlist,
      version: '0.1.0',
      invoke: (name, args) => invokeRpcTool(ctx, tools, name, args),
    });
    if (response.status === 204) return res.status(204).json(null);
    res.status(response.status).json(response.body);
  }) as never;
}

async function invokeRpcTool(ctx: PluginContext, tools: ToolDef[], name: string, args: unknown) {
  const tool = tools.find((item) => item.name === name);
  if (!tool) return { ok: false, error: `工具不存在: ${name}` };
  const mcpTraceId = `mcp-${Date.now()}`;
  const step = ctx.kernel.trace.startStep({ traceId: mcpTraceId, turn: 0, type: 'service_call', name: `mcp:${name}` });
  try {
    const result = await tool.handler(args, {
      traceId: mcpTraceId,
      turn: 0,
      sessionId: 'mcp',
      tenantId: 'mcp',
      sandboxRoot: ctx.config.get<string>('sandboxRoot', ctx.kernel.rootDir),
      cache: ctx.kernel.cache,
      trace: ctx.kernel.trace,
      approved: true,
      model: 'mcp',
      providerId: 'mcp',
    });
    step.finish({ outputSummary: result.ok ? 'MCP 调用完成' : (result.error ?? 'MCP 调用失败') });
    return result;
  } catch (err) {
    step.fail(err instanceof Error ? err.message : String(err));
    throw err;
  }
}
