/**
 * core/present/compile.ts —— recipe → ViewSpec v1。
 *
 * 只生成版式，不生成数据：data 里的 `$state` 绑定原样保留，
 * 由前端 Renderer + 宿主注入的 state 解析。
 */
import type { ViewPayload, ViewSpec, ViewValue } from '../../contracts/ui';
import { VIEW_SCHEMA_VERSION } from '../../contracts/ui';
import { fieldValue, has, RECIPE_IDS, recordOf, type RecipeId } from './recipes';
import { isRecord } from './validate';

type Data = Record<string, unknown>;

/** progress 兼容单个对象与数组：数组时每个进度条一个元素。 */
function addProgress(value: unknown, add: AddElement, body: string[]): void {
  const items = (Array.isArray(value) ? value : [value]).filter(isRecord);
  items.forEach((item, index) => {
    const id = items.length > 1 ? `progress-${index}` : 'progress';
    body.push(
      add(id, 'Progress', {
        ...item,
        label: fieldValue(item, 'label', ''),
        value: fieldValue(item, 'value', 0),
      }),
    );
  });
}

function propsOf(props: Record<string, unknown>): Record<string, ViewValue> {
  return Object.fromEntries(Object.entries(props).filter(([, value]) => value !== undefined)) as Record<string, ViewValue>;
}

type AddElement = (id: string, type: string, props?: Data, children?: string[]) => string;
type RecipeBody = (data: Data, add: AddElement, body: string[]) => void;

const recipeBodies: Record<RecipeId, RecipeBody> = {
  dashboard(data, add, body) {
    if (has(data, 'metrics')) body.push(add('metrics', 'KeyValue', { items: fieldValue(data, 'metrics', []), columns: 2 }));
    if (has(data, 'progress')) addProgress(data.progress, add, body);
    if (has(data, 'items')) body.push(add('items', 'List', { items: fieldValue(data, 'items', []) }));
  },
  compare(data, add, body) {
    body.push(
      add('table', 'Table', {
        columns: fieldValue(data, 'columns', []),
        rows: fieldValue(data, 'rows', []),
        caption: fieldValue(data, 'caption'),
      }),
    );
    if (has(data, 'conclusion')) body.push(add('conclusion', 'Callout', { tone: 'info', body: fieldValue(data, 'conclusion') }));
  },
  timeline(data, add, body) {
    body.push(add('timeline', 'Timeline', { items: fieldValue(data, 'items', []) }));
  },
  review(data, add, body) {
    if (has(data, 'files')) body.push(add('files', 'FileTree', { items: fieldValue(data, 'files', []) }));
    if (has(data, 'diff')) {
      const diff = recordOf(data, 'diff');
      body.push(add('diff', 'Diff', { title: fieldValue(diff, 'title'), lines: fieldValue(diff, 'lines', []) }));
    }
    if (has(data, 'summary')) body.push(add('summary', 'Text', { content: fieldValue(data, 'summary'), variant: 'body' }));
  },
  chart(data, add, body) {
    body.push(
      add('chart', 'Chart', {
        data: fieldValue(data, 'series', []),
        unit: fieldValue(data, 'unit'),
        max: fieldValue(data, 'max'),
      }),
    );
    if (has(data, 'summary')) body.push(add('summary', 'KeyValue', { items: fieldValue(data, 'summary', []), columns: 2 }));
  },
  sources(data, add, body) {
    body.push(add('sources', 'SourceList', { items: fieldValue(data, 'items', []) }));
  },
  plan(data, add, body) {
    body.push(add('plan', 'List', { items: fieldValue(data, 'items', []), ordered: true, checkable: true }));
    if (has(data, 'progress')) addProgress(data.progress, add, body);
  },
  form(data, add, body) {
    body.push(
      add('form', 'Form', {
        fields: fieldValue(data, 'fields', []),
        submitLabel: fieldValue(data, 'submitLabel', '提交'),
        ...(has(data, 'actionId') ? { action: fieldValue(data, 'actionId') } : {}),
        hint: fieldValue(data, 'hint'),
      }),
    );
  },
};

function buildSpec(recipe: RecipeId, data: Data, add: AddElement): void {
  const body: string[] = [];
  recipeBodies[recipe](data, add, body);
  if (has(data, 'note') && data.note) {
    const note = recordOf(data, 'note');
    const props = typeof data.note === 'string' ? { body: data.note } : { ...note, body: fieldValue(note, 'body', '') };
    body.push(add('note', 'Callout', props));
  }
  add(
    'root',
    'Card',
    { title: fieldValue(data, 'title', recipe === 'dashboard' ? '工作台' : ''), subtitle: fieldValue(data, 'subtitle') },
    body,
  );
}

export interface CompileResult {
  spec: ViewSpec;
  elements: number;
}

export function compileRecipe(recipe: RecipeId, data: Data = {}): CompileResult {
  const elements: ViewSpec['elements'] = {};
  const add = (id: string, type: string, props: Record<string, unknown> = {}, children: string[] = []) => {
    if (!elements[id]) {
      elements[id] = {
        type,
        ...(Object.keys(props).length ? { props: propsOf(props) } : {}),
        ...(children.length ? { children } : {}),
      };
    }
    return id;
  };
  // buildSpec 先写子节点、最后写 root；子节点不需要引用 root。
  buildSpec(recipe, data, add);
  return { spec: { root: 'root', elements }, elements: Object.keys(elements).length };
}

export function compilePayload(
  recipe: RecipeId,
  data: Data,
  state: Record<string, ViewValue>,
  meta: { sourceToolCallId?: string; sourceName?: string },
): ViewPayload {
  const compiled = compileRecipe(recipe, data);
  return {
    v: VIEW_SCHEMA_VERSION,
    spec: compiled.spec,
    ...(Object.keys(state).length ? { state } : {}),
    meta: {
      generatedBy: 'tool',
      createdAt: Date.now(),
      ...(meta.sourceToolCallId ? { sourceToolCallId: meta.sourceToolCallId } : {}),
      ...(meta.sourceName ? { sourceName: meta.sourceName } : {}),
    },
  };
}

export function isRecipeId(value: unknown): value is RecipeId {
  return typeof value === 'string' && (RECIPE_IDS as readonly string[]).includes(value);
}
