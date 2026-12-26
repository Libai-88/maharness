import type { PluginContext, ToolContext } from '../../kernel/plugin-api';
import { isFactActive, type MemoryFactInput } from './schema';
import type { MemoryRuntime } from './runtime';
import { FACT_TEXT_MAX } from './runtime';

export function registerMemoryFactTools(ctx: PluginContext, runtime: MemoryRuntime): void {
  registerRememberFact(ctx, runtime);
  registerRecallFacts(ctx, runtime);
  registerForgetFact(ctx, runtime);
  registerRevokeFact(ctx, runtime);
}

interface RememberArgs {
  text?: string;
  source?: MemoryFactInput['source'];
  confidence?: number;
  expiresAt?: number;
  conflictsWith?: string[];
  pinned?: boolean;
}

async function rememberFactHandler(runtime: MemoryRuntime, args: RememberArgs, tctx?: ToolContext) {
  const text = String(args.text ?? '').trim();
  if (!text) return { ok: false, error: '缺少 text' };
  if (text.length > FACT_TEXT_MAX) return { ok: false, error: `text 过长（≤${FACT_TEXT_MAX} 字符），请精简后再记忆` };
  const tenantId = tctx?.tenantId ?? 'default';
  const f = await runtime.remember(text, {
    source: args.source,
    confidence: args.confidence,
    expiresAt: args.expiresAt,
    conflictsWith: args.conflictsWith,
    pinned: args.pinned === true,
    tenantId,
  });
  if (!f) return { ok: false, error: '内容疑似包含凭据、私钥或敏感凭据路径，拒绝写入长期记忆' };
  return {
    ok: true,
    data: {
      id: f.id,
      count: runtime.facts.filter((item) => item.tenantId === tenantId).length,
      source: f.source,
      confidence: f.confidence,
      conflictsWith: f.conflictsWith,
      pinned: f.pinned,
    },
  };
}

function registerRememberFact(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'remember_fact',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: {
        type: 'object',
        required: ['id', 'count'],
        properties: { id: { type: 'string' }, count: { type: 'integer' }, source: { type: 'string' }, confidence: { type: 'number' } },
      },
      output: '{id, count, source, confidence, conflictsWith}',
      description: '记住一条长期事实（跨会话有效，持久化到 data/memory.json）。用于用户偏好、重要信息、任务结论。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '事实内容（一句话，简洁完整）' },
          source: { type: 'string', enum: ['user', 'agent', 'tool', 'import', 'system'] },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          expiresAt: { type: 'number', minimum: 0 },
          conflictsWith: { type: 'array', items: { type: 'string' } },
          pinned: { type: 'boolean', description: '是否置顶（置顶事实每轮优先召回）' },
        },
        required: ['text'],
      },
      handler(args: RememberArgs, tctx: ToolContext) {
        return rememberFactHandler(runtime, args, tctx);
      },
    },
  });
}

function registerRecallFacts(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read'],
      name: 'recall_facts',
      risk: 'low',
      costHint: 'low',
      sideEffect: 'read',
      contentTrust: 'untrusted',
      outputSchema: {
        type: 'object',
        required: ['count', 'facts'],
        properties: { count: { type: 'integer' }, facts: { type: 'array' } },
      },
      output: '{count, facts: [{id, text, ts, source, confidence, expiresAt, pinned, conflictsWith}]}',
      description: '查询长期记忆（按关键词过滤，返回最近 20 条，置顶事实始终优先；不传关键词返回全部最近记忆）。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '可选：关键词（大小写不敏感）' } },
      },
      async handler(args: { query?: string }, tctx: ToolContext) {
        const q = String(args.query ?? '')
          .trim()
          .toLowerCase();
        const tenantId = tctx?.tenantId ?? 'default';
        const list = [...runtime.facts]
          .filter((f) => f.tenantId === tenantId && isFactActive(f) && (!q || f.text.toLowerCase().includes(q)))
          .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.ts - a.ts)
          .slice(0, 20)
          .map((f) => ({
            id: f.id,
            text: f.text,
            ts: f.ts,
            source: f.source,
            confidence: f.confidence,
            expiresAt: f.expiresAt,
            pinned: f.pinned,
            conflictsWith: f.conflictsWith,
          }));
        return { ok: true, data: { count: list.length, facts: list } };
      },
    },
  });
}

function registerForgetFact(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'forget_fact',
      risk: 'medium',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: {
        type: 'object',
        required: ['removed', 'count'],
        properties: { removed: { type: 'string' }, count: { type: 'integer' } },
      },
      description: '删除一条长期记忆（按 recall_facts 返回的 id）。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '记忆 id' } },
        required: ['id'],
      },
      async handler(args: { id?: string }, tctx: ToolContext) {
        const id = String(args.id ?? '');
        const tenantId = tctx?.tenantId ?? 'default';
        const i = runtime.facts.findIndex((f) => f.id === id && f.tenantId === tenantId);
        if (i < 0) return { ok: false, error: `记忆不存在: ${id}` };
        runtime.facts.splice(i, 1);
        delete runtime.vectors[id];
        for (const fact of runtime.facts) {
          if (fact.conflictsWith.includes(id)) fact.conflictsWith = fact.conflictsWith.filter((item) => item !== id);
        }
        runtime.persist();
        return { ok: true, data: { removed: id, count: runtime.facts.filter((f) => f.tenantId === tenantId).length } };
      },
    },
  });
}

function registerRevokeFact(ctx: PluginContext, runtime: MemoryRuntime): void {
  ctx.register({
    kind: 'tool',
    tool: {
      version: '2.0.0',
      permissions: ['workspace.read', 'workspace.write'],
      name: 'revoke_fact',
      risk: 'medium',
      costHint: 'low',
      sideEffect: 'write',
      outputSchema: {
        type: 'object',
        required: ['revoked', 'revokedAt'],
        properties: { revoked: { type: 'string' }, revokedAt: { type: 'integer' } },
      },
      description: '撤回一条长期记忆（保留审计记录，但不再召回）；按 recall_facts 返回的 id。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      async handler(args: { id?: string }, tctx: ToolContext) {
        const id = String(args.id ?? '');
        const tenantId = tctx?.tenantId ?? 'default';
        const fact = runtime.facts.find((item) => item.id === id && item.tenantId === tenantId);
        if (!fact) return { ok: false, error: `记忆不存在: ${id}` };
        if (fact.revokedAt === undefined) {
          fact.revokedAt = Date.now();
          runtime.persist();
        }
        return { ok: true, data: { revoked: id, revokedAt: fact.revokedAt } };
      },
    },
  });
}
