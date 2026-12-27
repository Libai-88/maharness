/**
 * 工具画像与按需禁用 REST API（对标 Langfuse tool metrics + Claude Code disallowedTools）：
 * 画像来自真实 tool_call trace（次数/成功率/p50/p95/耗时/Token/成本/最近错误），禁用同时作用于：
 * 1) 模型可见工具目录 assembleRunTools；2) manage_tools / 动态解析 preflight（TOOL_DISABLED）。
 * 持久化写入 kernel.config 的 `tools.disabled`，重启后自动恢复。
 */
import type { Express } from 'express';
import type { RouteDeps } from './shared';
import { computeToolProfiles, normalizeDisabledTools, readDisabledTools, setDisabledTools } from '../host/adapters/chat';
import { auditSecurityAction } from '../http/audit-actions';

const PROTECTED_TOOLS = ['recall_tool_result', 'search_history', 'read_history'];

export function registerToolOpsRoutes(app: Express, deps: RouteDeps): void {
  const { kernel, store } = deps;
  setDisabledTools(kernel.config.get('tools.disabled', []));

  app.get('/api/tool-ops/profiles', (_req, res) => {
    const steps = kernel.trace.query(undefined, { type: 'tool_call', limit: 2000 });
    const catalog = kernel.plugins
      .toolCatalog()
      .filter((entry) => !entry.shadowedBy)
      .map((entry) => ({ name: entry.tool.name, pluginId: entry.pluginId }));
    const profiles = computeToolProfiles(steps, catalog);
    res.json({
      ok: true,
      disabled: readDisabledTools(),
      protectedTools: PROTECTED_TOOLS,
      profiles,
      sampleSize: steps.length,
    });
  });

  app.put('/api/tool-ops/disabled', (req, res) => {
    const disabled = normalizeDisabledTools(req.body?.disabled ?? []);
    const persisted = kernel.config.setPersistentBatch([['tools.disabled', disabled]]);
    if (!persisted) {
      res.status(409).json({ error: '配置持久化失败，未更新工具启停状态', code: 'CONFIG_PERSIST_FAILED' });
      return;
    }
    const applied = setDisabledTools(disabled);
    auditSecurityAction(store, {
      capability: 'tools.disabled.update',
      object: 'tools',
      reason: `禁用工具 ${applied.length} 个：${applied.slice(0, 8).join(', ') || '（已全部恢复）'}`,
    });
    res.json({ ok: true, disabled: applied });
  });
}
