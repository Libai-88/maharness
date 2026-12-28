/** core/blackboard/tools.ts —— 共享黑板工具注册（put/get/list/delete/purge）。 */
import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { type BlackboardPutOptions, type BlackboardService, type BlackboardWriteStrategy, MAX_ENTRIES, MAX_VALUE_CHARS } from './engine';

function registerPut(ctx: PluginContext, service: BlackboardService): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'blackboard_put',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: {
        type: 'object',
        required: ['key', 'bytes', 'updatedAt'],
        properties: { key: { type: 'string' }, bytes: { type: 'integer' }, updatedAt: { type: 'integer' } },
      },
      limits: `会话级；单值 ≤ ${MAX_VALUE_CHARS} 字符；每会话最多 ${MAX_ENTRIES} 条`,
      description: '写入会话共享黑板（默认覆盖同名 key；支持 TTL 与 lww/merge/keep-both 冲突策略）。',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', minLength: 1, maxLength: 80 },
          value: { description: '任意 JSON 值（结论、证据、路径清单等）' },
          tags: { type: 'array', items: { type: 'string' } },
          ttlMs: { type: 'integer', minimum: 1, description: '可选：存活毫秒数（≤30 天），到期自动清理' },
          strategy: {
            type: 'string',
            enum: ['overwrite', 'lww', 'merge', 'keep-both'],
            description: '覆盖 / 乐观锁 LWW / 对象浅合并 / 冲突保留双份',
          },
          expectedUpdatedAt: { type: 'integer', description: '可选：LWW 模式下期望的旧条目 updatedAt，不匹配则拒绝覆盖' },
        },
        required: ['key', 'value'],
      },
      async handler(
        args: {
          key?: string;
          value?: unknown;
          tags?: string[];
          ttlMs?: number;
          strategy?: BlackboardWriteStrategy;
          expectedUpdatedAt?: number;
        },
        tctx: ToolContext,
      ) {
        const key = String(args.key ?? '').trim();
        if (!key) return { ok: false, error: '缺少 key' };
        try {
          const options: BlackboardPutOptions = {
            ...(args.ttlMs !== undefined ? { ttlMs: Number(args.ttlMs) } : {}),
            ...(args.strategy ? { strategy: args.strategy } : {}),
            ...(args.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: Number(args.expectedUpdatedAt) } : {}),
          };
          return { ok: true, data: service.put(tctx.sessionId ?? '_default', key, args.value, args.tags, tctx.tenantId, options) };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
  });
}

function registerReadTools(ctx: PluginContext, service: BlackboardService): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'blackboard_get',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      contentTrust: 'untrusted',
      outputSchema: {
        type: 'object',
        required: ['key', 'value'],
        properties: { key: { type: 'string' }, value: {}, tags: { type: 'array' }, updatedAt: { type: 'integer' } },
      },
      description: '读取会话共享黑板中的一个 key。',
      parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
      async handler(args: { key?: string }, tctx: ToolContext) {
        const key = String(args.key ?? '');
        const entry = service.get(tctx.sessionId ?? '_default', key, tctx.tenantId);
        if (!entry) return { ok: false, error: `黑板 key 不存在: ${key}` };
        return { ok: true, data: { key, value: entry.value, tags: entry.tags, updatedAt: entry.updatedAt } };
      },
    },
  });
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'blackboard_list',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      outputSchema: {
        type: 'object',
        required: ['count', 'entries'],
        properties: { count: { type: 'integer' }, entries: { type: 'array' } },
      },
      description: '列出当前会话共享黑板的 key、标签和更新时间。',
      parameters: { type: 'object', properties: { prefix: { type: 'string', description: '可选 key 前缀' } } },
      async handler(args: { prefix?: string }, tctx: ToolContext) {
        const entries = service.list(tctx.sessionId ?? '_default', String(args.prefix ?? ''), tctx.tenantId);
        return { ok: true, data: { count: entries.length, entries } };
      },
    },
  });
}

function registerWriteTools(ctx: PluginContext, service: BlackboardService): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'blackboard_delete',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: { type: 'object', required: ['removed'], properties: { removed: { type: 'string' } } },
      description: '删除当前会话共享黑板中的一个 key。',
      parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
      async handler(args: { key?: string }, tctx: ToolContext) {
        const key = String(args.key ?? '');
        if (!service.delete(tctx.sessionId ?? '_default', key, tctx.tenantId)) return { ok: false, error: `黑板 key 不存在: ${key}` };
        return { ok: true, data: { removed: key } };
      },
    },
  });
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.write'],
      name: 'blackboard_purge',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: { type: 'object', required: ['removed'], properties: { removed: { type: 'integer' } } },
      description: '立即清理当前租户下所有已过期（TTL）的黑板条目。',
      parameters: { type: 'object', properties: {} },
      async handler(_args: Record<string, never>, tctx: ToolContext) {
        return { ok: true, data: service.purgeExpired(tctx.tenantId) };
      },
    },
  });
}

export function registerBlackboardTools(ctx: PluginContext, service: BlackboardService): void {
  registerPut(ctx, service);
  registerReadTools(ctx, service);
  registerWriteTools(ctx, service);
}
