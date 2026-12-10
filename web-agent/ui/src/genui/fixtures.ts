import type { ViewPayload } from '@/generated/ui';
import type { ViewIssueCode } from './spec';

export interface ViewFixture {
  id: string;
  title: string;
  description: string;
  payload: ViewPayload;
  /** 损坏用例期望命中的 issue code；正常用例为空。 */
  expectIssues?: ViewIssueCode[];
}

const meta = (generatedBy: 'tool' | 'model' = 'tool'): ViewPayload['meta'] => ({
  generatedBy,
  createdAt: 1765296000000,
  sourceName: 'genui-lab',
});

const dashboard: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: {
        type: 'Card',
        props: { title: '今日工作台', subtitle: '3 项进行中 · 1 项待确认' },
        children: ['metrics', 'progress', 'list', 'note'],
      },
      metrics: { type: 'Grid', props: { cols: 3, gap: 'sm' }, children: ['m1', 'm2', 'm3'] },
      m1: { type: 'Metric', props: { label: '待办', value: { $state: '/summary/todo' }, unit: '项' } },
      m2: { type: 'Metric', props: { label: '进行中', value: { $state: '/summary/doing' }, unit: '项', change: '+2' } },
      m3: { type: 'Metric', props: { label: '已完成', value: { $state: '/summary/done' }, unit: '项', tone: 'good' } },
      progress: { type: 'Progress', props: { label: '今日进度', value: { $state: '/summary/ratio' }, max: 100, tone: 'good' } },
      list: { type: 'List', props: { items: { $state: '/tasks' }, checkable: true } },
      note: { type: 'Text', props: { content: '先处理阻塞项，其余按截止时间排序。', variant: 'caption' } },
    },
  },
  state: {
    summary: { todo: 5, doing: 3, done: 7, ratio: 64 },
    tasks: [
      { title: '拆分 agent 工具调用阶段', detail: 'preflight / invoke / turn', done: true },
      { title: '生成式 UI 契约 v1', detail: 'contracts/ui.ts + 12 fixture', done: false },
      { title: 'P0 bake-off', detail: '对比 json-render / A2UI / 本地基线', done: false },
    ],
  },
  meta: meta('tool'),
};

const compare: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: {
        type: 'Card',
        props: { title: '三个方案，我建议 B', subtitle: '按首屏、改动面、风险三维比较' },
        children: ['table', 'note', 'action'],
      },
      table: {
        type: 'Table',
        props: {
          columns: ['方案', '首屏', '改动面', '风险'],
          rows: { $state: '/options' },
          highlight: 1,
          sortable: true,
          filterable: true,
          selectable: true,
          caption: '数据来自本会话的工具结果，未重抄。',
        },
      },
      note: { type: 'Callout', props: { title: '推荐理由', body: 'B 的首屏最慢，但改动面最小；A 的风险在权限模型。', tone: 'info' } },
      action: { type: 'Button', props: { label: '按 B 展开', action: 'pick-b', variant: 'primary' } },
    },
  },
  state: {
    options: [
      ['A', '0.9s', '12 个文件', '需要新权限'],
      ['B', '1.2s', '6 个文件', '复用现有审批'],
      ['C', '1.6s', '3 个文件', '只读，不能交互'],
    ],
  },
  actions: [{ id: 'pick-b', kind: 'prompt', label: '按 B 展开', text: '按方案 B 展开实施步骤。', emphasis: 'primary' }],
  meta: meta('model'),
};

const timeline: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: { type: 'Card', props: { title: '这次 run 发生了什么', subtitle: '从工具探测到视图渲染' }, children: ['timeline', 'callout'] },
      timeline: { type: 'Timeline', props: { items: { $state: '/events' } } },
      callout: { type: 'Callout', props: { title: '当前状态', body: 'P0 契约已建立，渲染基线可跑通 6 个正常 fixture。', tone: 'success' } },
    },
  },
  state: {
    events: [
      { time: '09:12', title: '工具探测', detail: 'provider 返回 confirmed，工具面立即生效。', status: 'done' },
      { time: '09:18', title: '主循环拆分', detail: 'preflight / invoke / turn 三段落地。', status: 'done' },
      { time: '10:04', title: '生成式 UI 契约', detail: 'contracts/ui.ts 与生成物同步。', status: 'active' },
      { time: '待定', title: 'P1 present_view', detail: '等 P0 bake-off 结论。', status: 'pending' },
    ],
  },
  meta: meta('tool'),
};

const review: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: {
        type: 'Card',
        props: { title: '审阅 contracts/ui.ts', subtitle: '1 个新增文件 · 2 个修改' },
        children: ['tree', 'diff', 'callout', 'actions'],
      },
      tree: { type: 'FileTree', props: { items: { $state: '/files' } } },
      diff: { type: 'Diff', props: { title: 'contracts/ui.ts', lines: { $state: '/diff' } } },
      callout: { type: 'Callout', props: { title: '未验证', body: '这是 P0 契约，尚未经过 json-render 的真实流式输入。', tone: 'warn' } },
      actions: { type: 'Stack', props: { direction: 'row', gap: 'sm' }, children: ['open', 'copy'] },
      open: { type: 'Button', props: { label: '打开文件', action: 'open-file', variant: 'secondary' } },
      copy: { type: 'Button', props: { label: '复制 diff', action: 'copy-diff', variant: 'ghost' } },
    },
  },
  state: {
    files: [
      { path: 'contracts/', status: 'clean' },
      { path: 'contracts/ui.ts', status: 'added' },
      { path: 'ui/src/genui/spec.ts', status: 'added' },
      { path: 'ui/src/genui/View.tsx', status: 'added' },
      { path: 'ui/src/generated/ui.ts', status: 'modified' },
    ],
    diff: [
      { kind: 'context', text: 'export interface ViewPayload {' },
      { kind: 'add', text: '  v: typeof VIEW_SCHEMA_VERSION;' },
      { kind: 'add', text: '  spec: ViewSpec;' },
      { kind: 'add', text: '  state?: Record<string, ViewValue>;' },
      { kind: 'context', text: '  meta: ViewMeta;' },
      { kind: 'context', text: '}' },
    ],
  },
  actions: [
    { id: 'open-file', kind: 'open', label: '打开文件', url: 'https://example.com/contracts-ui' },
    { id: 'copy-diff', kind: 'copy', label: '复制 diff', value: '...' },
  ],
  meta: meta('model'),
};

const sources: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: { type: 'Card', props: { title: '结论、来源与成本', subtitle: '同一份数据，三种看法' }, children: ['tabs'] },
      tabs: {
        type: 'Tabs',
        props: {
          tabs: [
            { id: 'answer', label: '结论' },
            { id: 'sources', label: '来源' },
            { id: 'cost', label: '成本' },
          ],
        },
        children: ['answer', 'sources', 'cost'],
      },
      answer: { type: 'Stack', props: { gap: 'sm' }, children: ['answer-text', 'chart'] },
      'answer-text': {
        type: 'Text',
        props: { content: 'A2UI 的跨端覆盖最广，但协议面更大；json-render 的 flat spec 更贴近当前约束。', variant: 'body' },
      },
      chart: { type: 'Chart', props: { data: { $state: '/cost' }, unit: 'k token' } },
      sources: { type: 'SourceList', props: { items: { $state: '/sources' } } },
      cost: { type: 'Chart', props: { data: { $state: '/cost' }, unit: 'k token' } },
    },
  },
  state: {
    sources: [
      { title: 'json-render specs', href: 'https://json-render.dev/docs/specs', note: 'flat spec / catalog / renderer', kind: '文档' },
      { title: 'A2UI renderers', href: 'https://a2ui.org/ecosystem/renderers/', note: 'React / Lit / Angular / Flutter', kind: '文档' },
      { title: 'OpenUI', href: 'https://www.openui.com/', note: 'OpenUI Lang / Gateway', kind: '产品' },
    ],
    cost: [
      { label: '纯文本', value: 1.2 },
      { label: 'json-render', value: 0.42 },
      { label: 'OpenUI Lang', value: 0.18 },
    ],
  },
  meta: meta('model'),
};

const form: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: { type: 'Card', props: { title: '先定三个参数', subtitle: '提交后只发一条消息，不直接执行' }, children: ['form', 'callout'] },
      form: {
        type: 'Form',
        props: {
          fields: [
            {
              name: 'scope',
              label: '这次先做哪一层？',
              type: 'select',
              options: ['只做 inline 视图', 'inline + 动作', '打开 artifact panel'],
            },
            {
              name: 'engine',
              label: '引擎偏好',
              type: 'radio',
              options: ['json-render', 'A2UI', '先 bake-off 再定'],
              value: '先 bake-off 再定',
            },
            { name: 'budget', label: '单视图元素上限', type: 'range', min: 40, max: 120, value: 80 },
            { name: 'note', label: '补充约束', type: 'textarea', placeholder: '例如：不要紫色、不要卡片套卡片' },
          ],
          submitLabel: '发送',
          action: 'submit',
          hint: '只发消息，不写文件。',
        },
      },
      callout: { type: 'Callout', props: { title: '边界', body: '表单不会直接改代码；提交后由你确认才进入下一步。', tone: 'info' } },
    },
  },
  actions: [{ id: 'submit', kind: 'prompt', label: '发送', text: '按以上参数继续。' }],
  meta: meta('model'),
};

const chart: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: { type: 'Card', props: { title: '各层耗时', subtitle: 'P1 一次真实 run 的近似拆分' }, children: ['chart', 'note'] },
      chart: { type: 'Chart', props: { data: { $state: '/stages' }, unit: 's', max: 40 } },
      note: { type: 'Text', props: { content: '模型调用仍是主要成本；渲染本身不是瓶颈。', variant: 'caption' } },
    },
  },
  state: {
    stages: [
      { label: '工具发现', value: 6 },
      { label: '模型生成', value: 28 },
      { label: 'sources 回读', value: 2 },
      { label: '渲染', value: 1 },
    ],
  },
  meta: meta('tool'),
};

const plan: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: { type: 'Card', props: { title: 'P2 执行清单', subtitle: '本地勾选不会写回后端' }, children: ['steps', 'action', 'export'] },
      steps: { type: 'List', props: { items: { $state: '/steps' }, ordered: true, checkable: true, filterable: true } },
      action: { type: 'Button', props: { label: '按清单开始', action: 'start', variant: 'primary' } },
      export: { type: 'Button', props: { label: '导出计划', action: 'export-plan', variant: 'outline' } },
    },
  },
  state: {
    steps: [
      { title: '实现表格排序与筛选', detail: '本地状态，不发请求', done: true },
      { title: '接通「来自视图」标记', detail: 'prompt 动作先填入输入框', done: false },
      { title: '补 chart/plan fixture', detail: '保证 8 个 recipe 都有样张', done: false },
    ],
  },
  actions: [
    { id: 'start', kind: 'prompt', label: '按清单开始', text: '按这个清单开始执行 P2。', emphasis: 'primary' },
    {
      id: 'export-plan',
      kind: 'export',
      label: '导出计划',
      value: '步骤,状态\n实现表格排序与筛选,完成\n接通「来自视图」标记,进行中\n补 chart/plan fixture,进行中',
    },
  ],
  meta: meta('model'),
};

const badComponent: ViewPayload = {
  v: 1,
  spec: { root: 'root', elements: { root: { type: 'Magic', props: { content: '不应该渲染' } } } },
  meta: meta(),
};

const missingRoot: ViewPayload = {
  v: 1,
  spec: { root: 'nope', elements: { root: { type: 'Text', props: { content: 'root 指错了' } } } },
  meta: meta(),
};

const cycle: ViewPayload = {
  v: 1,
  spec: {
    root: 'a',
    elements: {
      a: { type: 'Stack', props: { gap: 'sm' }, children: ['b'] },
      b: { type: 'Stack', props: { gap: 'sm' }, children: ['a'] },
    },
  },
  meta: meta(),
};

const missingChild: ViewPayload = {
  v: 1,
  spec: { root: 'a', elements: { a: { type: 'Stack', props: { gap: 'sm' }, children: ['ghost'] } } },
  meta: meta(),
};

const tooMany: ViewPayload = {
  v: 1,
  spec: {
    root: 'root',
    elements: {
      root: { type: 'Stack', props: { gap: 'xs' }, children: Array.from({ length: 80 }, (_, index) => `t${index}`) },
      ...Object.fromEntries(
        Array.from({ length: 80 }, (_, index) => [`t${index}`, { type: 'Text', props: { content: `第 ${index + 1} 行` } }]),
      ),
    },
  },
  meta: meta(),
};

const unknownState: ViewPayload = {
  v: 1,
  spec: { root: 'root', elements: { root: { type: 'Metric', props: { label: '缺失数据', value: { $state: '/missing' } } } } },
  state: {},
  meta: meta(),
};

export const VALID_FIXTURES: ViewFixture[] = [
  { id: 'dashboard', title: '工作台', description: '指标 + 进度 + 可勾选列表；数据全部走 $state。', payload: dashboard },
  { id: 'compare', title: '方案对比', description: '表格 + 高亮 + 结论 + 一个 prompt 动作。', payload: compare },
  { id: 'timeline', title: '时间线', description: '事件状态与 detail，适合 run 复盘。', payload: timeline },
  { id: 'review', title: '文件审阅', description: '文件树 + diff + 风险提示 + 打开/复制。', payload: review },
  { id: 'sources', title: '来源与成本', description: 'Tabs 承载三种看法，避免一条消息多个视图。', payload: sources },
  { id: 'form', title: '澄清表单', description: 'select / radio / range / textarea；提交只发消息。', payload: form },
  { id: 'chart', title: '耗时图表', description: 'Chart 的 $state 绑定与单位/上限。', payload: chart },
  { id: 'plan', title: '执行清单', description: 'plan 版式；列表可勾选、可筛选，动作回填提示。', payload: plan },
];

export const BROKEN_FIXTURES: ViewFixture[] = [
  {
    id: 'bad-component',
    title: '未知组件',
    description: '目录外组件必须被挡住。',
    payload: badComponent,
    expectIssues: ['unknown_component'],
  },
  {
    id: 'missing-root',
    title: 'root 指错',
    description: 'root 必须指向存在的元素。',
    payload: missingRoot,
    expectIssues: ['unknown_root'],
  },
  { id: 'cycle', title: '环', description: '父子引用成环必须报错，不能递归到栈溢出。', payload: cycle, expectIssues: ['cycle'] },
  {
    id: 'missing-child',
    title: '子元素缺失',
    description: 'children 指向不存在的 key。',
    payload: missingChild,
    expectIssues: ['missing_child'],
  },
  { id: 'too-many', title: '超元素预算', description: '81 个元素超过 80 上限。', payload: tooMany, expectIssues: ['too_many_elements'] },
  {
    id: 'unknown-state',
    title: '绑定缺失',
    description: '$state 指向 state 里不存在的路径。',
    payload: unknownState,
    expectIssues: ['unknown_state_path'],
  },
];

export const ALL_FIXTURES = [...VALID_FIXTURES, ...BROKEN_FIXTURES];
