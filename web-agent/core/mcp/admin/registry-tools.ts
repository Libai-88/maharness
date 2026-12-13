import type { ToolContext } from '../../../kernel/plugin-api';
import { fetchRegistryServers, registryInstallCandidate } from '../registry';
import type { McpAdminContext, McpRuntimeHost } from '../runtime-types';
import { assertSafeMcpUrl } from '../security';
import { sanitize } from '../tool-adapter';

/** registry 发现与安装工具；注册顺序在 OAuth 工具之后。 */
export function registerRegistryTools(ctx: McpAdminContext, host: McpRuntimeHost): void {
  registerRegistrySearchTool(ctx, host);
  registerRegistryInstallTool(ctx, host);
}

async function registrySearch(host: McpRuntimeHost, args: { query?: string; limit?: number }) {
  const cfg = host.registryConfig();
  try {
    const list = await fetchRegistryServers({
      baseUrl: cfg.url,
      query: String(args.query ?? '').trim() || undefined,
      limit: Number(args.limit) || 20,
      assertUrl: async (url) => {
        await assertSafeMcpUrl(url, { allowPrivate: cfg.allowPrivate });
      },
    });
    return {
      ok: true,
      data: {
        registry: cfg.url,
        count: list.length,
        servers: list.map((entry) => {
          const candidate = registryInstallCandidate(entry, cfg.allowPrivate);
          return {
            name: entry.name,
            ...(entry.title ? { title: entry.title } : {}),
            ...(entry.description ? { description: entry.description } : {}),
            ...(entry.version ? { version: entry.version } : {}),
            installable: !!candidate,
            ...(candidate ? { transport: candidate.transport } : {}),
          };
        }),
      },
    };
  } catch (err) {
    return { ok: false, error: `MCP registry 搜索失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function registerRegistrySearchTool(ctx: McpAdminContext, host: McpRuntimeHost): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'mcp_registry_search',
      risk: 'medium',
      costHint: 'low',
      timeoutMs: 60_000,
      sideEffect: 'read',
      approval: true,
      output: '{servers: [{name, title?, description?, version?, installable, transport?}]}',
      outputSchema: {
        type: 'object',
        required: ['count', 'servers'],
        properties: { registry: { type: 'string' }, count: { type: 'integer' }, servers: { type: 'array' } },
      },
      description: '搜索 MCP registry。只返回元数据；installable 表示存在可安全落地的 npm stdio 或 https remote 形态。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索词；省略则列出前 N 个' },
          limit: { type: 'number', description: '1..100，默认 20' },
        },
      },
      handler: (args: { query?: string; limit?: number }) => registrySearch(host, args),
    },
  });
}

async function installRegistryCandidate(ctx: McpAdminContext, host: McpRuntimeHost, registryName: string, alias: string) {
  const cfg = host.registryConfig();
  try {
    const list = await fetchRegistryServers({
      baseUrl: cfg.url,
      query: registryName,
      limit: 50,
      assertUrl: async (url) => {
        await assertSafeMcpUrl(url, { allowPrivate: cfg.allowPrivate });
      },
    });
    const entry = list.find((item) => item.name === registryName);
    if (!entry) return { ok: false, error: `registry 中未找到 server: ${registryName}` };
    const candidate = registryInstallCandidate(entry, cfg.allowPrivate);
    if (!candidate) return { ok: false, error: '该条目没有可安全落地的 npm stdio 或 https remote 形态' };
    const config = ctx.config as typeof ctx.config & { persist?: (key: string, value: unknown) => void };
    if (config.persist) config.persist(`mcp.servers.${alias}`, candidate.cfg);
    else ctx.config.set(`mcp.servers.${alias}`, candidate.cfg);
    if (!host.servers) throw new Error('mcp.servers 配置不可写');
    host.servers[alias] = candidate.cfg;
    const count = await host.refresh(alias, candidate.cfg);
    host.setStatus(alias, { state: 'connected', tools: count, health: host.breakerFor(alias, candidate.cfg).snapshot() });
    return {
      ok: true,
      data: {
        server: alias,
        registry: registryName,
        transport: candidate.transport,
        tools: count,
        ...(candidate.note ? { note: candidate.note } : {}),
      },
    };
  } catch (err) {
    return { ok: false, error: `MCP registry 安装失败: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function registryInstall(
  ctx: McpAdminContext,
  host: McpRuntimeHost,
  args: { name?: string; server?: string; force?: boolean },
  tctx: ToolContext,
) {
  const denied = host.adminDenied(tctx, '安装全局 MCP server');
  if (denied) return { ok: false, error: denied };
  const registryName = String(args.name ?? '').trim();
  if (!registryName) return { ok: false, error: '缺少 registry server name' };
  const aliasDefault = sanitize(registryName.split('/').pop() ?? registryName).slice(0, 32) || 'mcp-server';
  const alias = String(args.server ?? aliasDefault)
    .trim()
    .toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(alias)) {
    return { ok: false, error: `本地别名非法: ${alias}（只允许小写字母、数字、-，且以字母/数字开头）` };
  }
  if (host.servers?.[alias] && args.force !== true) {
    return { ok: false, error: `MCP server 已存在: ${alias}（需要覆盖请传 force:true）` };
  }
  return installRegistryCandidate(ctx, host, registryName, alias);
}

function registerRegistryInstallTool(ctx: McpAdminContext, host: McpRuntimeHost): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'mcp_registry_install',
      risk: 'high',
      costHint: 'medium',
      timeoutMs: 120_000,
      sideEffect: 'irreversible',
      approval: true,
      output: '{server, registry, transport, tools, note?}',
      outputSchema: {
        type: 'object',
        required: ['server', 'registry', 'transport', 'tools'],
        properties: {
          server: { type: 'string' },
          registry: { type: 'string' },
          transport: { type: 'string' },
          tools: { type: 'integer' },
          note: { type: 'string' },
        },
      },
      description:
        '从 MCP registry 安装一个可验证条目：npm stdio（npx -y 固定包）或 https remote。写入 config.json 并立即连接；registry 提供的 env/命令模板不会被直接采用。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'registry 中的 server name（mcp_registry_search 返回的 name）' },
          server: { type: 'string', description: '可选：本地别名（小写字母/数字/-），默认取 name 最后一段' },
          force: { type: 'boolean', description: '覆盖同名本地配置' },
        },
        required: ['name'],
      },
      handler: (args: { name?: string; server?: string; force?: boolean }, tctx: ToolContext) => registryInstall(ctx, host, args, tctx),
    },
  });
}
