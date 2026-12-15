import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { BLOCK_CONTENT_MAX, BLOCK_NAME_MAX, MAX_BLOCKS_PER_TENANT, type MemoryRuntime } from './runtime';
import { inspectMemoryText } from './privacy';

export function registerMemoryBlockTools(ctx: PluginContext, runtime: MemoryRuntime): void {
  registerSetBlock(ctx, runtime);
  registerListBlocks(ctx, runtime);
  registerDeleteBlock(ctx, runtime);
}

function registerSetBlock(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'set_memory_block',
      risk: 'medium',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: {
        type: 'object',
        required: ['name', 'ts', 'blockCount'],
        properties: { name: { type: 'string' }, ts: { type: 'integer' }, blockCount: { type: 'integer' } },
      },
      output: '{name, ts}',
      description:
        '写入/更新一个核心记忆块（分层记忆 core 层）：常驻记忆，每轮对话自动注入。' +
        '用于高频且必须始终在场的记忆（用户偏好、项目约束、工作纪律、关键路径约定）。' +
        '低频/一次性事实用 remember_fact 存档案层即可，不要占用常驻块。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '块名（≤32 字符，如 user-profile / project-rules）' },
          content: { type: 'string', description: '块内容（≤1000 字符，一句话一条，简洁明确）' },
        },
        required: ['name', 'content'],
      },
      async handler(args: { name?: string; content?: string }, tctx: ToolContext) {
        const name = String(args.name ?? '').trim();
        const content = String(args.content ?? '').trim();
        if (!name) return { ok: false, error: '缺少 name' };
        if (name.length > BLOCK_NAME_MAX) return { ok: false, error: `块名过长（≤${BLOCK_NAME_MAX} 字符）` };
        if (!content) return { ok: false, error: '缺少 content' };
        if (content.length > BLOCK_CONTENT_MAX) return { ok: false, error: `块内容过长（≤${BLOCK_CONTENT_MAX} 字符），请拆分` };
        const tenantId = tctx?.tenantId ?? 'default';
        const privacy = inspectMemoryText(content);
        if (privacy.sensitive) return { ok: false, error: '核心记忆块疑似包含凭据、私钥或敏感凭据路径，拒绝写入' };
        const key = runtime.blockKey(tenantId, name);
        const tenantBlockCount = Object.keys(runtime.blocks).filter((item) => item.startsWith(`${tenantId}\0`)).length;
        if (!(key in runtime.blocks) && tenantBlockCount >= MAX_BLOCKS_PER_TENANT) {
          return { ok: false, error: `核心记忆块已达上限（${MAX_BLOCKS_PER_TENANT} 个），请先删除过时块` };
        }
        const b = runtime.setBlock(tenantId, name, content);
        return {
          ok: true,
          data: { name, ts: b.ts, blockCount: Object.keys(runtime.blocks).filter((key) => key.startsWith(`${tenantId}\0`)).length },
        };
      },
    },
  });
}

function registerListBlocks(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'list_memory_blocks',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      contentTrust: 'untrusted',
      outputSchema: {
        type: 'object',
        required: ['blocks'],
        properties: { blocks: { type: 'array' } },
      },
      output: '{blocks: [{name, content, ts}]}',
      description: '列出全部核心记忆块（常驻记忆，每轮自动注入）。',
      parameters: { type: 'object', properties: {} },
      async handler(_args: Record<string, unknown>, tctx: ToolContext) {
        const tenantId = tctx?.tenantId ?? 'default';
        const list = Object.entries(runtime.blocks)
          .filter(([key]) => key.startsWith(`${tenantId}\0`))
          .map(([key, b]) => ({ name: key.slice(tenantId.length + 1), content: b.content, ts: b.ts }))
          .sort((a, b) => b.ts - a.ts);
        return { ok: true, data: { blocks: list } };
      },
    },
  });
}

function registerDeleteBlock(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'delete_memory_block',
      risk: 'medium',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: {
        type: 'object',
        required: ['removed', 'blockCount'],
        properties: { removed: { type: 'string' }, blockCount: { type: 'integer' } },
      },
      description: '删除一个核心记忆块（按 list_memory_blocks 返回的 name）。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '块名' } },
        required: ['name'],
      },
      async handler(args: { name?: string }, tctx: ToolContext) {
        const name = String(args.name ?? '').trim();
        if (!name) return { ok: false, error: '缺少 name' };
        const tenantId = tctx?.tenantId ?? 'default';
        if (!runtime.deleteBlock(tenantId, name)) return { ok: false, error: `记忆块不存在: ${name}（list_memory_blocks 查看）` };
        return {
          ok: true,
          data: { removed: name, blockCount: Object.keys(runtime.blocks).filter((key) => key.startsWith(`${tenantId}\0`)).length },
        };
      },
    },
  });
}
