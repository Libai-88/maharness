// evals/codemode/dataset.ts —— Code-Mode 同模型 A/B 基准数据集与确定性叶工具（仅供离线基准运行，非单测）
import type { ToolDef, ToolResult } from '../../kernel/types';

export interface DocItem {
  id: string;
  title: string;
  tags: string[];
  value: number;
  content: string;
}

export interface OrderItem {
  id: string;
  status: 'paid' | 'pending' | 'shipped';
  region: 'east' | 'south' | 'west';
  amount: number;
}

const TOPICS: Array<[string, string[]]> = [
  ['agent', ['agent', 'core']],
  ['cache', ['cache', 'perf']],
  ['kernel', ['kernel', 'core']],
  ['memory', ['memory', 'infra']],
  ['sandbox', ['sandbox', 'infra']],
  ['tool', ['tool', 'agent']],
];

export const DOCS: DocItem[] = Array.from({ length: 24 }, (_, i) => {
  const id = `D${String(i + 1).padStart(2, '0')}`;
  const [name, baseTags] = TOPICS[i % TOPICS.length] ?? ['misc', []];
  const extra: string[] = i % 3 === 0 ? ['infra'] : [];
  const corePerf = i % 4 === 0 || i % 6 === 0 ? ['core', 'perf'] : [];
  const tags = [...new Set([...baseTags, ...extra, ...corePerf])];
  const bodyWords = Array.from({ length: 35 }, (__, k) => {
    if (k % 11 === i % 11) return 'sandbox';
    return k % 3 === 0 ? name : '模块';
  }).join(' ');
  return {
    id,
    title: `${name} 架构与调优指南 第${i + 1}期`,
    tags,
    value: (i + 1) * 17 + (i % 5) * 3,
    content: `本文讨论 ${name} 的实现细节与工程权衡，背景涉及系统演进与性能调优，附注编号 ${i + 1}。正文摘录：${bodyWords}。`,
  };
});

export const ORDERS: OrderItem[] = Array.from({ length: 60 }, (_, i) => ({
  id: `O${String(i + 1).padStart(3, '0')}`,
  status: i % 5 === 0 ? 'shipped' : i % 2 === 0 ? 'paid' : 'pending',
  region: i % 3 === 0 ? 'east' : i % 3 === 1 ? 'south' : 'west',
  amount: 120 + ((i * 73) % 880),
}));

export const CATEGORIES = ['cpu', 'gpu', 'ram', 'ssd', 'nic'] as const;
const BASE_PRICES: Record<string, number> = { cpu: 1800, gpu: 5200, ram: 650, ssd: 720, nic: 410 };

export const ITEMS = CATEGORIES.flatMap((cat) =>
  Array.from({ length: 8 }, (_, k) => ({
    id: `${cat}-${k + 1}`,
    category: cat,
    price: (BASE_PRICES[cat] ?? 0) + k * (cat === 'gpu' ? 210 : 35),
    description: `${cat.toUpperCase()} 型号规格说明，详细参数描述第${k + 1}项，适用于企业级工作站场景。`,
  })),
);

export const USERS = Array.from({ length: 10 }, (_, i) => ({
  id: `U${i + 1}`,
  name: `用户${i + 1}`,
  score: 300 + ((i * 173) % 950),
  note: '用户信用与积分备注信息，包含历史活动记录等较长文本说明。',
}));

export interface BenchContext {
  summaryWrites: Array<{ key: string; total: number }>;
}

export function buildLeafTools(ctx: BenchContext): ToolDef[] {
  return [
    {
      name: 'search_docs',
      version: '1.0.0',
      description: '按关键词搜索文档标题或标签，返回匹配文档摘要列表（id/title/tags/snippet）。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const a = raw as { query: string; limit?: number };
        const q = String(a.query ?? '').toLowerCase();
        const matched = DOCS.filter((d) => d.title.toLowerCase().includes(q) || d.tags.some((t) => t.toLowerCase().includes(q)));
        return {
          ok: true,
          data: matched.slice(0, a.limit ?? 50).map((d) => ({ id: d.id, title: d.title, tags: d.tags, snippet: d.content.slice(0, 110) })),
        };
      },
    },
    {
      name: 'read_doc',
      version: '1.0.0',
      description: '按文档 id 读取完整文档（含全文 content 与 value 字段）；id 不存在时返回 ok:false。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const id = String((raw as { id?: string }).id);
        const doc = DOCS.find((d) => d.id === id);
        if (!doc)
          return { ok: false, error: `文档不存在: ${id}`, failure: { code: 'NOT_FOUND', retryable: false, outcome: 'not_started' } };
        return { ok: true, data: doc };
      },
    },
    {
      name: 'query_orders',
      version: '1.0.0',
      description: '分页查询订单，支持 status/region 过滤；单页上限 20 条，返回 { items, total, page, pageSize }。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: {
        type: 'object',
        properties: { status: { type: 'string' }, region: { type: 'string' }, page: { type: 'number' }, pageSize: { type: 'number' } },
      },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const a = raw as { status?: string; region?: string; page?: number; pageSize?: number };
        const filtered = ORDERS.filter((o) => (!a.status || o.status === a.status) && (!a.region || o.region === a.region));
        const page = Math.max(1, Math.floor(a.page ?? 1));
        const pageSize = Math.min(20, Math.max(1, Math.floor(a.pageSize ?? 20)));
        const items = filtered.slice((page - 1) * pageSize, page * pageSize);
        return { ok: true, data: { items, total: filtered.length, page, pageSize } };
      },
    },
    {
      name: 'list_items',
      version: '1.0.0',
      description: '按分类列出全部商品（含规格描述），分类可选 cpu/gpu/ram/ssd/nic。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: { type: 'object', properties: { category: { type: 'string' } }, required: ['category'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const cat = String((raw as { category?: string }).category);
        return { ok: true, data: ITEMS.filter((i) => i.category === cat) };
      },
    },
    {
      name: 'lookup_user',
      version: '1.0.0',
      description: '按用户 id（如 U1..U10）查询积分 score 与档案备注。',
      permissions: ['workspace.read'],
      sideEffect: 'read',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const u = USERS.find((item) => item.id === String((raw as { id?: string }).id));
        if (!u) return { ok: false, error: '用户不存在' };
        return { ok: true, data: u };
      },
    },
    {
      name: 'record_summary',
      version: '1.0.0',
      description: '将汇总结果写入台账（有副作用写操作），返回 { savedKey, total }。',
      permissions: ['workspace.write'],
      sideEffect: 'write',
      parameters: { type: 'object', properties: { key: { type: 'string' }, total: { type: 'number' } }, required: ['key', 'total'] },
      outputSchema: { type: 'object' },
      async handler(raw) {
        const a = raw as { key: string; total: number };
        ctx.summaryWrites.push({ key: String(a.key), total: Number(a.total) });
        return { ok: true, data: { savedKey: String(a.key), total: Number(a.total) } };
      },
    },
  ];
}

export function toOpenAiTools(tools: ToolDef[]) {
  return tools.map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

export function shapeToolResultForModel(result: ToolResult): unknown {
  if (result.ok) return result.data !== undefined ? result.data : result;
  return { ok: false, code: result.failure?.code ?? 'TOOL_ERROR', error: result.error ?? '工具执行失败' };
}

export async function executeLeafTool(tools: ToolDef[], name: string, argsJson: string): Promise<string> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return JSON.stringify({ ok: false, error: `工具不存在或未授权: ${name}` });
  let args: unknown = {};
  try {
    args = JSON.parse(argsJson || '{}');
  } catch {
    return JSON.stringify({ ok: false, error: '工具参数不是合法 JSON' });
  }
  try {
    const result = (await tool.handler(args, { turn: 0 } as never)) as ToolResult;
    return JSON.stringify(shapeToolResultForModel(result));
  } catch (err) {
    return JSON.stringify({ ok: false, error: String((err as Error)?.message ?? err) });
  }
}
