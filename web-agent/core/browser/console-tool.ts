/** 浏览器控制台/页面异常只读工具。 */
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { MAX_CONSOLE_ENTRIES } from './page';
import type { BrowserDeps } from './index';

export function registerBrowserConsole(ctx: PluginContext, deps: BrowserDeps): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'browser_console',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      contentTrust: 'untrusted',
      output: '{count, total, entries: [{type, text, at, location?}]}',
      outputSchema: {
        type: 'object',
        required: ['count', 'total', 'entries'],
        properties: { count: { type: 'integer' }, total: { type: 'integer' }, entries: { type: 'array' } },
      },
      description: '查看当前浏览器会话捕获的控制台日志与页面异常（最多 200 条），用于调试前端报错。',
      parameters: {
        type: 'object',
        properties: {
          level: { type: 'string', description: '可选：按类型过滤，如 error / warning / pageerror' },
          filter: { type: 'string', description: '可选：文本或位置子串过滤' },
          max: { type: 'integer', minimum: 1, maximum: 200 },
        },
      },
      async handler(args: { level?: string; filter?: string; max?: number }, tctx: ToolContext) {
        const session = deps.sessions.get(deps.sessionKey(tctx));
        if (!session) return { ok: false, error: '浏览器未打开，请先 browser_open' };
        const level = String(args.level ?? '')
          .trim()
          .toLowerCase();
        const filter = String(args.filter ?? '')
          .trim()
          .toLowerCase();
        const max = Math.max(1, Math.min(MAX_CONSOLE_ENTRIES, Math.floor(Number(args.max) || 50)));
        const matched = session.console.filter(
          (entry) =>
            (!level || entry.type.toLowerCase() === level) &&
            (!filter || `${entry.text} ${entry.location ?? ''}`.toLowerCase().includes(filter)),
        );
        const entries = matched.slice(-max);
        return { ok: true, data: { count: entries.length, total: matched.length, entries } };
      },
    },
  });
}
