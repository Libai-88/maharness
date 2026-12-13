import type { ToolContext } from '../../../kernel/plugin-api';
import type { McpAdminContext, McpRuntimeHost } from '../runtime-types';
import { registerRegistryTools } from './registry-tools';

/** 写/网络管理工具：重连、OAuth、registry。注册顺序与拆分前一致。 */
export function registerManageTools(ctx: McpAdminContext, host: McpRuntimeHost): void {
  registerReconnectTool(ctx, host);
  registerOauthLoginTool(ctx, host);
  registerOauthCompleteTool(ctx, host);
  registerOauthStatusTool(ctx, host);
  registerOauthLogoutTool(ctx, host);
  registerRegistryTools(ctx, host);
}

async function reconnect(host: McpRuntimeHost, args: { server?: string }, tctx: ToolContext) {
  const denied = host.adminDenied(tctx, '重连全局 MCP server');
  if (denied) return { ok: false, error: denied };
  const target = String(args.server ?? '').trim();
  const entries = target ? [[target, host.servers?.[target]] as const] : Object.entries(host.servers ?? {});
  if (target && !host.servers?.[target]) return { ok: false, error: `MCP server 不存在: ${target}` };
  const results: { server: string; ok: boolean; tools?: number; error?: string }[] = [];
  for (const [name, cfg] of entries) {
    if (!cfg || (cfg.type !== 'stdio' && cfg.type !== 'http')) {
      results.push({ server: name, ok: false, error: 'server 配置缺失或类型非法' });
      continue;
    }
    try {
      const count = await host.refresh(name, cfg, true);
      results.push({ server: name, ok: true, tools: count });
    } catch (err) {
      host.cleanupServer(name, cfg, err);
      results.push({ server: name, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return {
    ok: results.some((result) => result.ok),
    data: { results },
    ...(results.some((result) => !result.ok) && results.every((result) => !result.ok)
      ? { error: results.map((result) => `${result.server}: ${result.error}`).join('；') }
      : {}),
  };
}

function registerReconnectTool(ctx: McpAdminContext, host: McpRuntimeHost): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network'],
      name: 'mcp_reconnect',
      risk: 'medium',
      costHint: 'low',
      timeoutMs: 120_000,
      sideEffect: 'external',
      approval: true,
      output: '{results: [{server, ok, tools, error?}]}',
      outputSchema: {
        type: 'object',
        required: ['results'],
        properties: { results: { type: 'array' } },
      },
      description: '重连一个或全部 MCP server，刷新工具清单并回收失效工具。用于 server 重启、令牌轮换或网络恢复后。',
      parameters: {
        type: 'object',
        properties: {
          server: { type: 'string', description: '可选：只重连指定 server；省略则重连全部已配置 server' },
        },
      },
      handler: (args: { server?: string }, tctx: ToolContext) => reconnect(host, args, tctx),
    },
  });
}

async function oauthLogin(host: McpRuntimeHost, args: { server?: string }, tctx: ToolContext) {
  const denied = host.adminDenied(tctx, '发起全局 MCP OAuth 登录');
  if (denied) return { ok: false, error: denied };
  const results: { server: string; url?: string; redirectUri?: string; error?: string }[] = [];
  for (const [name, cfg] of host.oauthEntries(args.server)) {
    try {
      const client = host.oauthClientFor(name, cfg);
      if (!client) throw new Error('server 未配置 OAuth');
      const authorization = await client.authorizationUrl();
      results.push({ server: name, url: authorization.url, redirectUri: authorization.redirectUri });
    } catch (err) {
      results.push({ server: name, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return {
    ok: results.some((result) => !!result.url),
    data: { results },
    ...(results.length && results.every((result) => !result.url)
      ? { error: results.map((result) => `${result.server}: ${result.error}`).join('；') }
      : {}),
  };
}

function registerOauthLoginTool(ctx: McpAdminContext, host: McpRuntimeHost): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network'],
      name: 'mcp_oauth_login',
      risk: 'medium',
      costHint: 'low',
      sideEffect: 'external',
      approval: true,
      output: '{results: [{server, url, redirectUri, error?}]}',
      outputSchema: {
        type: 'object',
        required: ['results'],
        properties: { results: { type: 'array' } },
      },
      description: '为配置了 OAuth 的 MCP server 生成授权链接。用户完成授权后，把回调 URL 中的 code 交给 mcp_oauth_complete。',
      parameters: {
        type: 'object',
        properties: {
          server: { type: 'string', description: '可选：只处理指定 server；省略则处理全部 OAuth server' },
        },
      },
      handler: (args: { server?: string }, tctx: ToolContext) => oauthLogin(host, args, tctx),
    },
  });
}

async function oauthComplete(host: McpRuntimeHost, args: { server?: string; code?: string; state?: string }, tctx: ToolContext) {
  const denied = host.adminDenied(tctx, '完成全局 MCP OAuth 登录');
  if (denied) return { ok: false, error: denied };
  const name = String(args.server ?? '').trim();
  const code = String(args.code ?? '').trim();
  if (!name || !code) return { ok: false, error: '缺少 server 或 code' };
  const cfg = host.servers?.[name];
  if (!cfg || cfg.auth?.type !== 'oauth') return { ok: false, error: `MCP server 未配置 OAuth: ${name}` };
  const client = host.oauthClientFor(name, cfg);
  if (!client) return { ok: false, error: `MCP OAuth 客户端不可用: ${name}` };
  try {
    await client.complete(code, args.state);
    const count = await host.refresh(name, cfg, true);
    host.setStatus(name, { state: 'connected', tools: count, health: host.breakerFor(name, cfg).snapshot() });
    return { ok: true, data: { server: name, tools: count, auth: client.status() } };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `MCP OAuth 完成失败 [${name}]: ${message}` };
  }
}

function registerOauthCompleteTool(ctx: McpAdminContext, host: McpRuntimeHost): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['network'],
      name: 'mcp_oauth_complete',
      risk: 'medium',
      costHint: 'low',
      timeoutMs: 60_000,
      sideEffect: 'external',
      approval: true,
      output: '{server, tools, auth}',
      outputSchema: {
        type: 'object',
        required: ['server', 'tools', 'auth'],
        properties: { server: { type: 'string' }, tools: { type: 'integer' }, auth: { type: 'object' } },
      },
      description: '用 OAuth 授权回调中的 code 换取 token，并立即重连对应的 MCP server。',
      parameters: {
        type: 'object',
        properties: {
          server: { type: 'string' },
          code: { type: 'string', description: '授权回调 URL 中的 code 参数' },
          state: { type: 'string', description: '可选：回调 URL 中的 state，用于校验授权会话' },
        },
        required: ['server', 'code'],
      },
      handler: (args: { server?: string; code?: string; state?: string }, tctx: ToolContext) => oauthComplete(host, args, tctx),
    },
  });
}

function registerOauthStatusTool(ctx: McpAdminContext, host: McpRuntimeHost): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'mcp_oauth_status',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      output: '{servers: [{server, state, expiresAt?, redirectUri?}]}',
      outputSchema: {
        type: 'object',
        required: ['count', 'servers'],
        properties: { count: { type: 'integer' }, servers: { type: 'array' } },
      },
      description: '查看各 MCP server 的 OAuth 登录状态（authorized / authorization-pending / login-required）。',
      parameters: { type: 'object', properties: {} },
      async handler() {
        const list = host.oauthEntries().map(([name, cfg]) => ({
          server: name,
          ...(host.oauthClientFor(name, cfg)?.status() ?? { state: 'login-required' as const }),
        }));
        return { ok: true, data: { count: list.length, servers: list } };
      },
    },
  });
}

async function oauthLogout(host: McpRuntimeHost, args: { server?: string }, tctx: ToolContext) {
  const denied = host.adminDenied(tctx, '退出全局 MCP OAuth');
  if (denied) return { ok: false, error: denied };
  const name = String(args.server ?? '').trim();
  const cfg = name ? host.servers?.[name] : undefined;
  if (!cfg) return { ok: false, error: `未知 MCP server: ${name || '(空)'}` };
  if (cfg.auth?.type !== 'oauth') return { ok: false, error: `MCP server ${name} 未配置 OAuth` };
  const client = host.oauthClientFor(name, cfg);
  if (!client) return { ok: false, error: `MCP server ${name} 的 OAuth 客户端未初始化` };
  client.logout();
  host.unregisterTools(name);
  host.closeConnection(name);
  host.setStatus(name, { state: 'auth-required', tools: 0, error: '已退出 OAuth，请重新调用 mcp_oauth_login' });
  return { ok: true, data: { server: name, cleared: true, tools: 0 } };
}

function registerOauthLogoutTool(ctx: McpAdminContext, host: McpRuntimeHost): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'mcp_oauth_logout',
      risk: 'medium',
      costHint: 'low',
      approval: true,
      sideEffect: 'write',
      output: '{server, cleared, tools}',
      outputSchema: {
        type: 'object',
        required: ['server', 'cleared', 'tools'],
        properties: { server: { type: 'string' }, cleared: { type: 'boolean' }, tools: { type: 'integer' } },
      },
      description: '退出指定 MCP server 的 OAuth：清除本地加密 token、关闭连接并回收已注册工具。服务端授权仍需在授权方撤销。',
      parameters: {
        type: 'object',
        properties: { server: { type: 'string', description: 'MCP server 名称' } },
        required: ['server'],
      },
      handler: (args: { server?: string }, tctx: ToolContext) => oauthLogout(host, args, tctx),
    },
  });
}
