/**
 * core/present/recipes.ts —— 生成式 UI 的 8 个 Tier A recipe 目录。
 *
 * recipe 只描述「版式 + 字段名」，不拥有数据：data 里的值可以是
 * `{ "$state": "/sourceKey/path" }`，由宿主的 sources 回读注入 state。
 */
import type { ViewValue } from '../../contracts/ui';

export const RECIPE_IDS = ['dashboard', 'compare', 'timeline', 'review', 'chart', 'sources', 'plan', 'form'] as const;
export type RecipeId = (typeof RECIPE_IDS)[number];

export interface RecipeDoc {
  id: RecipeId;
  name: string;
  useWhen: string;
  fields: string;
}

export const RECIPES: readonly RecipeDoc[] = [
  {
    id: 'dashboard',
    name: '工作台',
    useWhen: '汇总多个指标、进度和待办',
    fields: 'title?, subtitle?, metrics?(KeyValue items), progress?({label,value,max,tone}), items?(List), note?({title,body,tone})',
  },
  {
    id: 'compare',
    name: '方案对比',
    useWhen: '两个以上方案/文件/选项按列比较',
    fields: 'title?, subtitle?, columns:string[], rows:(string|number)[][], conclusion?, note?',
  },
  {
    id: 'timeline',
    name: '时间线',
    useWhen: '按时间顺序展示过程、事件或提交',
    fields: 'title?, subtitle?, items?({title,detail,time,tone}[]), note?',
  },
  {
    id: 'review',
    name: '审阅',
    useWhen: '文件改动、diff、风险与结论',
    fields: 'title?, subtitle?, files?({path,status}[]), diff?({title,lines:{kind,text}[]}), summary?, note?',
  },
  {
    id: 'chart',
    name: '数据分布',
    useWhen: '一组可比数值（长度、耗时、成本、数量）',
    fields: 'title?, subtitle?, series?({label,value,tone}[]), unit?, max?, summary?(KeyValue items), note?',
  },
  {
    id: 'sources',
    name: '来源',
    useWhen: '网页、文件、引用和出处列表',
    fields: 'title?, subtitle?, items?({title,href,note,kind}[]), note?',
  },
  {
    id: 'plan',
    name: '执行计划',
    useWhen: '多步任务的步骤与完成状态',
    fields: 'title?, subtitle?, items?({title,detail,done}[]), progress?({label,value,max}), note?',
  },
  {
    id: 'form',
    name: '澄清表单',
    useWhen: '需要用户补一个或几个字段才能继续',
    fields:
      'title?, subtitle?, fields({name,label,type,options,value,placeholder,min,max,step}[]), actionId?(省略时自动补 prompt 提交动作；自定义时对应 actions 中的 prompt), submitLabel?, hint?, note?',
  },
];

export const CATALOG_PROMPT = [
  '生成式 UI 版式（recipe）：',
  ...RECIPES.map((item) => `- ${item.id}（${item.name}）：${item.useWhen}；字段：${item.fields}`),
  '',
  '规则：',
  '1. 只在“视图比纯文字明显更清楚”时使用；每条消息最多一个视图。',
  '2. 工具结果里的数据不要重抄：sources 每个 key 传 tool_call_id（模型可见的 call_… id）或 {name:"工具名"}（取当前 run 最近一次成功结果）；data 里用 {"$state":"/<key>/<path>"} 引用，该 key 成为 state 根。',
  '3. 没有来源数据时才用字面量；字面量只放标题、结论、列名这类短文本。',
  '4. action=catalog 只返回说明；传 recipe 可看该版式的完整示例；action=render 才产出视图。传了 spec 且校验失败时会按 recipe 自动回退。',
  '5. 组件限制在 20 个白名单内；单视图 ≤80 元素、spec/state 各 ≤24KB、嵌套 ≤6 层。',
  '6. form 不写 actionId/actions 时服务端会自动补 prompt 提交动作；metrics/progress/items 等列表字段也接受 {items:[...]} 包装并会归一化。',
].join('\n');

/** `$state` / `$item` / `$index` / `$literal` / `$format` 都是合法绑定；这里只做透传。 */
export function fieldValue(data: Record<string, unknown> | undefined, key: string, fallback: ViewValue = ''): ViewValue {
  const value = data?.[key];
  return (value === undefined ? fallback : value) as ViewValue;
}

export function recordOf(data: Record<string, unknown> | undefined, key: string): Record<string, unknown> {
  const value = data?.[key];
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function has(data: Record<string, unknown> | undefined, key: string): boolean {
  return data?.[key] !== undefined;
}
