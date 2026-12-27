/**
 * MCP 管理 REST API：委托给 MCP 插件注册的 service:mcp-admin。
 * 本文件只做参数转发与错误状态码映射，不直接读取 env/header 密钥值，不绕过插件生命周期。
 * 权限：/api/mcp 已在 http/authorization.ts 中整组要求 admin token。
 */
import type { Express, Response } from 'express';
import type { RouteDeps } from './shared';
import type { McpAdminService } from '../host/adapters/mcp';
import { auditSecurityAction } from '../http/audit-actions';

function getService(deps: RouteDeps): McpAdminService | undefined {
  return deps.kernel.plugins.resolveService('service:mcp-admin') as McpAdminService | undefined;
}

function statusOfError(error: unknown): number {
  const code = String((error as { code?: string })?.code ?? '');
  if (code === 'MCP_SERVER_NOT_FOUND' || code === 'TEMPLATE_NOT_FOUND') return 404;
  if (code === 'PROMPT_NOT_ALLOWED') return 403;
  if (code === 'TEMPLATE_QUOTA') return 409;
  if (code === 'MCP_NOT_CONNECTED') return 503;
  if (code.startsWith('INVALID_') || code === 'PROMPT_NOT_FOUND') return 400;
  return 502;
}

function sendFailure(res: Response, error: unknown): void {
  res.status(statusOfError(error)).json({
    error: error instanceof Error ? error.message : String(error),
    code: (error as { code?: string })?.code,
  });
}

function unavailable(res: Response): void {
  res.status(503).json({ error: 'MCP 插件未运行或未提供管理服务（service:mcp-admin）', code: 'MCP_SERVICE_UNAVAILABLE' });
}

function writeAudit(deps: RouteDeps, capability: string, object: string, reason?: string): void {
  auditSecurityAction(deps.store, { capability, object, reason });
}

export function registerMcpAdminRoutes(app: Express, deps: RouteDeps): void {
  registerMcpServerPolicyRoutes(app, deps);
  registerMcpRuntimeAndPromptRoutes(app, deps);
  registerMcpTemplateCrudRoutes(app, deps);
  registerMcpTemplateBundleRoutes(app, deps);
}

function registerMcpServerPolicyRoutes(app: Express, deps: RouteDeps): void {
  app.get('/api/mcp/servers', (_req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    res.json({ ok: true, servers: svc.listServers() });
  });

  app.post('/api/mcp/servers/:name/tool-policy', (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    const name = String(req.params.name ?? '');
    try {
      const server = svc.setToolPolicy(name, req.body ?? {});
      writeAudit(deps, 'mcp.tool_policy.update', `${name}/${String(req.body?.tool ?? '*')}`, `approval=${server.approval}`);
      res.json({ ok: true, server });
    } catch (error) {
      sendFailure(res, error);
    }
  });

  app.post('/api/mcp/servers/:name/policy', (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    const name = String(req.params.name ?? '');
    try {
      const server = svc.updateServerPolicy(name, req.body ?? {});
      writeAudit(
        deps,
        'mcp.server_policy.update',
        name,
        `approval=${server.approval}, prompts=${server.prompts.length}, autoReconnect=${server.reconnect.auto}`,
      );
      res.json({ ok: true, server });
    } catch (error) {
      sendFailure(res, error);
    }
  });
}

function registerMcpRuntimeAndPromptRoutes(app: Express, deps: RouteDeps): void {
  app.post('/api/mcp/servers/:name/reconnect', async (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    const name = String(req.params.name ?? '');
    try {
      const result = await svc.reconnectNow(name);
      writeAudit(deps, result.ok ? 'mcp.reconnect.success' : 'mcp.reconnect.failed', name, result.error ?? `tools=${result.tools ?? 0}`);
      res.status(result.ok ? 200 : 502).json({ ok: result.ok, error: result.error, server: result.server });
    } catch (error) {
      sendFailure(res, error);
    }
  });

  app.post('/api/mcp/servers/:name/reset-retry', (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    try {
      res.json({ ok: true, server: svc.resetAutoReconnect(String(req.params.name ?? '')) });
    } catch (error) {
      sendFailure(res, error);
    }
  });

  app.get('/api/mcp/servers/:name/prompts', async (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    try {
      res.json({ ok: true, ...(await svc.listRemotePrompts(String(req.params.name ?? ''))) });
    } catch (error) {
      sendFailure(res, error);
    }
  });

  app.post('/api/mcp/servers/:name/prompts/get', async (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    try {
      const args = req.body?.args && typeof req.body.args === 'object' ? (req.body.args as Record<string, string>) : {};
      res.json({ ok: true, ...(await svc.getRemotePrompt(String(req.params.name ?? ''), String(req.body?.name ?? ''), args)) });
    } catch (error) {
      sendFailure(res, error);
    }
  });
}

function registerMcpTemplateCrudRoutes(app: Express, deps: RouteDeps): void {
  app.get('/api/mcp/prompt-templates', (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    const query = typeof req.query.q === 'string' ? req.query.q : undefined;
    const tag = typeof req.query.tag === 'string' ? req.query.tag : undefined;
    const favorite = req.query.favorite === 'true' ? true : req.query.favorite === 'false' ? false : undefined;
    res.json({ ok: true, templates: svc.listTemplates({ query, tag, favorite }) });
  });

  app.post('/api/mcp/prompt-templates', (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    try {
      const template = svc.createTemplate(req.body);
      writeAudit(deps, 'mcp.prompt_template.create', template.id, template.title);
      res.status(201).json({ ok: true, template });
    } catch (error) {
      sendFailure(res, error);
    }
  });

  app.put('/api/mcp/prompt-templates/:id', (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    try {
      const template = svc.updateTemplate(String(req.params.id ?? ''), req.body);
      writeAudit(deps, 'mcp.prompt_template.update', template.id, template.title);
      res.json({ ok: true, template });
    } catch (error) {
      sendFailure(res, error);
    }
  });

  app.delete('/api/mcp/prompt-templates/:id', (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    const id = String(req.params.id ?? '');
    const removed = svc.deleteTemplate(id);
    if (removed) writeAudit(deps, 'mcp.prompt_template.delete', id, 'deleted');
    res.json({ ok: true, removed });
  });
}

function registerMcpTemplateBundleRoutes(app: Express, deps: RouteDeps): void {
  app.post('/api/mcp/prompt-templates/render', (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    try {
      const vars = req.body?.vars && typeof req.body.vars === 'object' ? (req.body.vars as Record<string, unknown>) : {};
      res.json({ ok: true, ...svc.renderTemplate(String(req.body?.id ?? ''), vars) });
    } catch (error) {
      sendFailure(res, error);
    }
  });

  app.post('/api/mcp/prompt-templates/export', (_req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    res.json(svc.exportTemplates());
  });

  app.post('/api/mcp/prompt-templates/import', (req, res) => {
    const svc = getService(deps);
    if (!svc) return unavailable(res);
    try {
      const strategy = (req.body?.strategy ?? 'skip') as 'skip' | 'overwrite' | 'rename';
      const stats = svc.importTemplates(req.body?.bundle, strategy);
      writeAudit(
        deps,
        'mcp.prompt_templates.import',
        'prompt-templates',
        `${strategy}: added=${stats.added}, overwritten=${stats.overwritten}`,
      );
      res.json({ ok: true, stats });
    } catch (error) {
      sendFailure(res, error);
    }
  });
}
