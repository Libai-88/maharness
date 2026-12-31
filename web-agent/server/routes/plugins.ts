/**
 * server/routes/plugins.ts —— 插件管理 + Capabilities Registry（能力发现）
 */
import type { Express } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { openInExplorer, type RouteDeps } from './shared';
import { toolDomain } from '../../kernel/tool-domain';

/** 常见插件错误 → 修复建议（面向用户的技术指引） */
function suggestFix(errorMsg: string): string | undefined {
  if (!errorMsg) return undefined;
  const lower = errorMsg.toLowerCase();
  if (lower.includes('缺少依赖') || lower.includes('依赖未加载')) {
    const match = errorMsg.match(/依赖[插件:\s]+[:：]?\s*(\S+)/);
    const dep = match?.[1] ?? 'xxx';
    return `请先安装并启用依赖插件「${dep}」，然后重试。`;
  }
  if (lower.includes('配置校验失败')) return '请检查 config.json 中该插件的配置是否符合 schema 要求。';
  if (lower.includes('超时')) return '插件启动超时，可能在 onLoad/onStart 中有耗时操作或死循环。';
  if (lower.includes('解析失败') || (lower.includes('syntax') && lower.includes('json')))
    return 'plugin.json 格式错误，请用 JSON 校验器检查后修复。';
  if (lower.includes('找不到') || lower.includes('does not exist')) return '入口文件不存在，请检查 plugin.json 的 "entry" 字段。';
  if (lower.includes('id 冲突') || lower.includes('不一致')) return '插件 id 与已注册插件冲突，请修改为唯一值。';
  if (lower.includes('熔断')) return '插件连续失败已进入熔断保护，系统会在冷却后自动重试。';
  return undefined;
}

function capabilitiesPayload(kernel: RouteDeps['kernel']) {
  const tools = kernel.plugins.capabilities('tool').map((c) => ({
    name: c.tool.name,
    risk: c.tool.risk ?? 'low',
    costHint: c.tool.costHint ?? 'low',
    approval: c.tool.approval ?? false,
    limits: c.tool.limits ?? null,
    description: c.tool.description,
  }));
  const contexts = kernel.plugins
    .capabilities('context')
    .map((c) => ({ id: c.context.id, weight: c.context.weight ?? 0, description: c.context.description }));
  const personas = kernel.plugins
    .capabilities('persona')
    .map((c) => ({ id: c.persona.id, name: c.persona.name, priority: c.persona.priority ?? 0 }));
  return {
    tools: tools.sort((a, b) => a.name.localeCompare(b.name)),
    contexts,
    personas,
    byRisk: {
      high: tools.filter((t) => t.risk === 'high').map((t) => t.name),
      medium: tools.filter((t) => t.risk === 'medium').map((t) => t.name),
    },
  };
}

function navPayload(kernel: RouteDeps['kernel']) {
  const items = kernel.plugins.navContributions().map((c) => {
    const base = `/api/plugins/${c.pluginId}/${c.mount}`;
    return {
      key: `plugin:${c.pluginId}`,
      pluginId: c.pluginId,
      pluginName: c.name,
      label: c.nav.label,
      icon: c.nav.icon ?? null,
      order: c.nav.order ?? 0,
      mode: c.nav.mode,
      // 前端直接用这两个字段：iframe → src；panel → 取 JSON；module → 动态 import moduleUrl
      url: c.nav.mode === 'iframe' ? `${base}${c.nav.page ?? '/page'}` : c.nav.mode === 'panel' ? `${base}${c.nav.panel ?? '/panel'}` : '',
      moduleUrl: c.moduleUrl,
      statusUrl: c.nav.status ? `${base}${c.nav.status}` : null,
      statusIntervalMs: c.nav.statusIntervalMs ?? 6000,
    };
  });
  return { items };
}

function pluginListPayload(kernel: RouteDeps['kernel']) {
  // kernel 侧 list() 是不暴露内部结构的投影（无 caps 字段）；caps 从实例补齐
  return kernel.plugins.list().map((p) => ({
    id: p.manifest.id,
    name: p.manifest.name,
    version: p.manifest.version,
    state: p.state,
    caps: (kernel.plugins.get(p.manifest.id)?.caps ?? []).map((c) => c.kind),
    error: p.error,
    fixSuggestion: p.error ? suggestFix(p.error) : undefined,
    essential: p.manifest.essential,
    execution: p.manifest.execution,
    circuitBreaker: p.circuitBreaker,
    // F5：是否受目录监听（true = 保存即热重载；false = core/ 内置插件，改动需重载/重启）
    watched: p.watched === true,
  }));
}

function servePluginUi(kernel: RouteDeps['kernel'], pluginId: string, rawRel: string, res: import('express').Response): void {
  const inst = kernel.plugins.get(pluginId);
  const rel = String(rawRel).replace(/\\/g, '/');
  if (!inst || !rel || rel.includes('..')) {
    res.status(404).end();
    return;
  }
  const root = join(inst.dir, 'ui');
  const file = join(root, rel);
  if (!file.startsWith(root + sep) || !/\.(js|mjs|css|map|json)$/.test(file)) {
    res.status(404).end();
    return;
  }
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.type(basename(file));
    res.send(readFileSync(file));
  } catch {
    res.status(404).end();
  }
}

async function pluginAction(kernel: RouteDeps['kernel'], id: string, action: unknown, res: import('express').Response): Promise<void> {
  try {
    if (action === 'enable') await kernel.plugins.enable(id);
    else if (action === 'disable') await kernel.plugins.disable(id);
    else if (action === 'reload') await kernel.plugins.reload(id);
    else if (action === 'uninstall') await kernel.plugins.uninstall(id);
    else {
      res.status(400).json({ error: `未知操作: ${action}` });
      return;
    }
    const inst = kernel.plugins.get(id);
    res.json({ ok: true, state: inst?.state ?? 'uninstalled' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

export function registerPluginRoutes(app: Express, deps: RouteDeps): void {
  const { kernel } = deps;
  // ---------- Capabilities Registry（能力发现） ----------
  /** 动态能力注册表：LLM 能力/风险/成本/审批/限制一目了然（人类与前端可查） */
  app.get('/api/capabilities', (_req, res) => res.json(capabilitiesPayload(kernel)));
  app.get('/api/tools', (_req, res) =>
    res.json(
      kernel.plugins.toolCatalog().map((entry) => ({
        name: entry.tool.name,
        domain: toolDomain(entry.tool.name),
        pluginId: entry.pluginId,
        shadowedBy: entry.shadowedBy ?? null,
        risk: entry.tool.risk ?? 'low',
        costHint: entry.tool.costHint ?? 'low',
        sideEffect: entry.tool.sideEffect ?? 'external',
        idempotent: entry.tool.idempotent ?? false,
        contentTrust: entry.tool.contentTrust ?? 'trusted',
        approval: entry.tool.approval ?? false,
        description: entry.tool.description,
      })),
    ),
  );
  // ---------- 前端页面贡献（声明式导航） ----------
  app.get('/api/nav', (_req, res) => res.json(navPayload(kernel)));
  // 插件前端模块静态托管（nav.mode='module'）：只服务插件目录 ui/ 下的 js/css/map/json，防目录穿越
  app.get(/^\/api\/plugins\/([^/]+)\/ui\/(.+)$/, (req, res) => servePluginUi(kernel, req.params[0], req.params[1], res));
  // ---------- 插件管理 ----------
  app.get('/api/plugins', (_req, res) => res.json(pluginListPayload(kernel)));
  app.get('/api/plugins/diagnostics', (_req, res) => res.json(kernel.plugins.diagnostics()));
  app.post('/api/plugins/:id/actions', (req, res) => pluginAction(kernel, String(req.params.id), req.body?.action, res));
  // 用系统文件管理器打开插件源码目录
  app.post('/api/plugins/:id/open', (req, res) => {
    const inst = kernel.plugins.get(String(req.params.id));
    if (!inst) {
      res.status(404).json({ error: '插件不存在' });
      return;
    }
    if (!existsSync(inst.dir)) {
      res.status(404).json({ error: '插件目录不存在' });
      return;
    }
    openInExplorer(inst.dir);
    res.json({ ok: true, path: inst.dir });
  });
  // 插件配置只读查看：返回 config.<pluginId>.* 的键值对
  app.get('/api/plugins/:id/config', (req, res) => {
    const id = String(req.params.id);
    const inst = kernel.plugins.get(id);
    if (!inst) {
      res.status(404).json({ error: '插件不存在' });
      return;
    }
    res.json({ id, config: kernel.config.section(id), schema: inst.manifest.config ?? null });
  });
}
