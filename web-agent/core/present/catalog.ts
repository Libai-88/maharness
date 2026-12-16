/**
 * core/present/catalog.ts —— present_view catalog 的按 recipe 返回内容。
 *
 * 不传 recipe：目录总览 + 下一步提示（控制 token）；传 recipe：字段说明 + 可复制示例。
 */
import { CATALOG_PROMPT, RECIPES, RECIPE_IDS, type RecipeId } from './recipes';

export interface RecipeExample {
  data: Record<string, unknown>;
  actions?: Record<string, unknown>[];
}

export const RECIPE_EXAMPLES: Record<RecipeId, RecipeExample> = {
  dashboard: {
    data: {
      title: '工作区总览',
      subtitle: 'maharness/web-agent',
      metrics: [
        { label: '文件数', value: '12' },
        { label: '测试', value: '全部通过' },
      ],
      progress: { label: '本轮任务', value: 3, max: 5 },
      items: [{ title: '下一步', detail: '补真实模型验收' }],
      note: { title: '提示', body: '数据来自 list_dir 与测试输出' },
    },
  },
  compare: {
    data: {
      title: '方案对比',
      columns: ['维度', '方案 A', '方案 B'],
      rows: [
        ['耗时', '2 天', '5 天'],
        ['风险', '中', '低'],
      ],
      conclusion: '优先方案 A',
    },
  },
  timeline: {
    data: {
      title: '执行过程',
      items: [
        { time: '09:00', title: '开始分析', detail: '读取日志', status: 'done' },
        { time: '10:30', title: '修复中', status: 'active' },
        { time: '11:00', title: '复测', status: 'pending' },
      ],
    },
  },
  review: {
    data: {
      title: '改动审阅',
      files: [{ path: 'src/a.ts', status: 'modified' }],
      diff: {
        title: 'src/a.ts',
        lines: [
          { kind: 'add', text: '+ const a = 1;' },
          { kind: 'context', text: ' const b = 2;' },
        ],
      },
      summary: '只增加一个常量，不改变行为',
    },
  },
  chart: {
    data: {
      title: '耗时对比',
      unit: 'ms',
      series: [
        { label: '构建', value: 1200 },
        { label: '测试', value: 800 },
      ],
      summary: [{ label: '总计', value: '2000 ms' }],
    },
  },
  sources: {
    data: {
      title: '参考来源',
      items: [{ title: '文档标题', href: 'https://example.com', note: '一句话说明', kind: 'web' }],
    },
  },
  plan: {
    data: {
      title: '执行计划',
      items: [
        { title: '读取代码', detail: '定位入口', done: true },
        { title: '修改并验证', done: false },
      ],
      progress: { label: '进度', value: 1, max: 2 },
    },
  },
  form: {
    data: {
      title: '确认范围',
      fields: [
        { name: 'scope', label: '范围', type: 'select', options: ['本次改动', '全部模块'], value: '本次改动' },
        { name: 'note', label: '补充说明', type: 'textarea', placeholder: '可选' },
      ],
      submitLabel: '继续',
      actionId: 'submit',
    },
    actions: [{ id: 'submit', kind: 'prompt', label: '提交', text: '按以下表单内容继续执行：' }],
  },
};

export interface CatalogData {
  catalog: string;
  recipes: typeof RECIPES;
  examples?: Record<string, RecipeExample>;
  elements: number;
  sources: string[];
}

function recipeCatalog(id: RecipeId): CatalogData {
  const doc = RECIPES.find((item) => item.id === id);
  const lines = [
    `recipe ${id}（${doc?.name ?? id}）：${doc?.useWhen ?? ''}`,
    `字段：${doc?.fields ?? ''}`,
    '示例 data 见 examples.data（可直接改写）。用已有工具结果时，先给 sources 传 tool_call_id（模型可见的 call_… id）或 {name:"工具名"}，再把 data 字段写成 {"$state":"/<key>/<path>"}，例如 {"items":{"$state":"/files/items"}}。',
  ];
  if (id === 'form')
    lines.push('actions 可省略：服务端会自动补 prompt 提交动作；要自定义就传 actions，并让 actionId 指向 id 相同的 prompt 动作。');
  return {
    catalog: lines.join('\n'),
    recipes: RECIPES.filter((item) => item.id === id),
    examples: { [id]: RECIPE_EXAMPLES[id] },
    elements: 0,
    sources: [],
  };
}

/** action=catalog 的返回；recipe 缺省返回总览，非法 recipe 返回可操作的错误。 */
export function catalogResult(recipe: unknown): { ok: true; data: CatalogData } | { ok: false; error: string } {
  if (recipe === undefined || recipe === null || recipe === '') {
    return {
      ok: true,
      data: {
        catalog: `${CATALOG_PROMPT}\n下一步：直接 action:"render" 并给 recipe 与 data；想看某个版式的完整示例就先传 recipe 再调用 catalog。`,
        recipes: RECIPES,
        elements: 0,
        sources: [],
      },
    };
  }
  if (typeof recipe !== 'string' || !(RECIPE_IDS as readonly string[]).includes(recipe)) {
    return { ok: false, error: `未知 recipe: ${String(recipe)}；可用：${RECIPE_IDS.join('、')}` };
  }
  return { ok: true, data: recipeCatalog(recipe as RecipeId) };
}
