/**
 * server/routes/commands.ts —— 斜杠命令（内置命令表 + 插件命令 + 导入的 Claude 命令模板 + 命令分发）
 * BUILTIN_COMMANDS 是外壳层（server）关注的用户交互契约，定义在 command-helpers.ts；
 * 对话模式/角色等策略见 core/chat/policy.ts。
 */
import type { Express } from 'express';
import { getChatRuntime, tenantIdOf, type RouteDeps } from './shared';
import { listImportedCommands, renderImportedCommand } from '../claude-import/service';
import { buildCommandList, buildHelpLines, resolveModel, runNonBuiltinCommand } from './command-helpers';

export function registerCommandRoutes(app: Express, deps: RouteDeps): void {
  const { kernel, store } = deps;
  const dataDir = kernel.paths?.data ?? '';

  /** 当前全部命令（内置 + 插件 + 已导入 Claude 模板），供前端命令面板渲染 */
  app.get('/api/commands/list', (_req, res) => {
    res.json({ commands: buildCommandList(dataDir, kernel.plugins.capabilities('command')) });
  });

  app.post('/api/commands', async (req, res) => {
    const input = String(req.body?.input ?? '').trim();
    const sessionId = req.body?.sessionId ? String(req.body.sessionId) : undefined;
    if (!input.startsWith('/')) return res.status(400).json({ error: '非斜杠命令' });
    const [name, ...rest] = input.slice(1).trim().split(/\s+/);
    const arg = rest.join(' ').trim();

    const fail = (error: string, status = 400) => res.status(status).json({ ok: false, error });

    switch (name) {
      case 'help': {
        return res.json({
          ok: true,
          type: 'message',
          data: { text: buildHelpLines(kernel.plugins.capabilities('command'), listImportedCommands(dataDir)) },
        });
      }
      case 'new':
        return res.json({ ok: true, type: 'action', data: { action: 'new_session' } });
      case 'clear': {
        if (!sessionId) return fail('缺少会话');
        if (!store.getSession(sessionId, tenantIdOf(req))) return fail('会话不存在', 404);
        store.clearSessionMessages(sessionId);
        return res.json({ ok: true, type: 'action', data: { action: 'clear' } });
      }
      case 'plan':
      case 'goal':
      case 'normal': {
        if (!sessionId) return fail('缺少会话');
        if (!store.getSession(sessionId, tenantIdOf(req))) return fail('会话不存在', 404);
        // normal = 回到主代理（handoff 角色清空）+ 普通模式；plan/goal 保留角色（角色与模式正交）
        const roleReset = name === 'normal' ? { role: '' } : {};
        store.updateSession(sessionId, { mode: name, planPending: name === 'plan' ? 1 : 0, ...roleReset });
        return res.json({ ok: true, type: 'action', data: { action: 'set_mode', mode: name, roleReset: name === 'normal' } });
      }
      case 'model': {
        if (!sessionId) return fail('缺少会话');
        if (!store.getSession(sessionId, tenantIdOf(req))) return fail('会话不存在', 404);
        const hit = resolveModel(getChatRuntime(kernel)?.providers, arg);
        if (!hit) return fail(`未找到模型: ${arg}（用 /help 查看，或查看右上角模型列表）`);
        store.updateSession(sessionId, { model: hit.model, provider: hit.provider.id });
        return res.json({ ok: true, type: 'action', data: { action: 'set_model', provider: hit.provider.id, model: hit.model } });
      }
      default: {
        const out = await runNonBuiltinCommand(
          kernel.plugins.capabilities('command'),
          renderImportedCommand(dataDir, name, arg),
          name,
          rest,
        );
        return res.status(out.status).json(out.body);
      }
    }
  });
}
