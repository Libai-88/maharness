/**
 * ui/src/genui/catalog.ts —— 生成式 UI 的组件目录 v1（20 个）
 *
 * 目录是安全边界：模型只能使用这里声明的组件名，不能发明 HTML/React。
 * 这里只描述「名字 + 允许的 props + 子节点约束」，具体渲染在 registry/。
 */

export const COMPONENT_NAMES = [
  // 布局 4
  'Stack',
  'Grid',
  'Card',
  'Tabs',
  // 数据 7
  'Text',
  'List',
  'KeyValue',
  'Metric',
  'Badge',
  'Table',
  'Timeline',
  // 视觉 4
  'Chart',
  'Progress',
  'Diff',
  'Media',
  // 文件 / 来源 2
  'FileTree',
  'SourceList',
  // 动作 3
  'Button',
  'Form',
  'Callout',
] as const;

export type ComponentName = (typeof COMPONENT_NAMES)[number];

export interface ComponentSpec {
  /** 允许的 props；`$state` 等绑定可出现在任意 prop 内。 */
  props: readonly string[];
  /** 建议必填；缺失只记 warning，渲染端仍尽量给出可读结果。 */
  required?: readonly string[];
  /** children 约束：none 不接收；any 可选；one-or-more 至少一个。 */
  children?: 'none' | 'any' | 'one-or-more';
}

export const CATALOG: Record<ComponentName, ComponentSpec> = {
  Stack: { props: ['gap', 'direction', 'align'], children: 'one-or-more' },
  Grid: { props: ['cols', 'gap'], children: 'one-or-more' },
  Card: { props: ['title', 'subtitle', 'tone'], children: 'any' },
  Tabs: { props: ['tabs', 'active'], children: 'one-or-more' },

  Text: { props: ['content', 'variant', 'tone'], children: 'none' },
  List: { props: ['items', 'ordered', 'checkable', 'filterable'], required: ['items'], children: 'none' },
  KeyValue: { props: ['items', 'columns'], required: ['items'], children: 'none' },
  Metric: { props: ['label', 'value', 'unit', 'change', 'tone'], required: ['label', 'value'], children: 'none' },
  Badge: { props: ['label', 'tone'], required: ['label'], children: 'none' },
  Table: {
    props: ['columns', 'rows', 'highlight', 'caption', 'sortable', 'filterable', 'selectable', 'widths'],
    required: ['columns', 'rows'],
    children: 'none',
  },
  Timeline: { props: ['items'], required: ['items'], children: 'none' },

  Chart: { props: ['kind', 'data', 'unit', 'max'], required: ['data'], children: 'none' },
  Progress: { props: ['label', 'value', 'max', 'tone'], required: ['value'], children: 'none' },
  Diff: { props: ['title', 'lines'], required: ['lines'], children: 'none' },
  Media: { props: ['src', 'alt', 'caption', 'kind'], required: ['src'], children: 'none' },

  FileTree: { props: ['items', 'collapsible'], required: ['items'], children: 'none' },
  SourceList: { props: ['items'], required: ['items'], children: 'none' },

  Button: { props: ['label', 'action', 'variant'], required: ['label', 'action'], children: 'none' },
  Form: { props: ['fields', 'submitLabel', 'action', 'hint'], required: ['fields', 'action'], children: 'none' },
  Callout: { props: ['title', 'body', 'tone'], children: 'none' },
};

export function isComponentName(value: string): value is ComponentName {
  return Object.hasOwn(CATALOG, value);
}

/** 给 `present_view` 的版式清单（P1 用；P0 只作为文档/测试常量）。 */
export const CATALOG_PROMPT = [
  '可用组件（只能从这里选）：',
  ...COMPONENT_NAMES.map((name) => {
    const spec = CATALOG[name];
    const required = spec.required?.length ? `；必填：${spec.required.join(', ')}` : '';
    return `- ${name}: ${spec.props.join(', ') || '无 props'}${required}`;
  }),
].join('\n');
