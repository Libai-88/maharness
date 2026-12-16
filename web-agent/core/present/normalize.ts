/**
 * core/present/normalize.ts —— 把模型常见的近似形状归一化为 recipe 约定的数据形状。
 *
 * 只做「同义改写」，不替模型编造内容：归一化后仍由 validateRecipe 做语义校验，
 * 缺失或错误的字段会带着修复示例返回给模型。
 */
import { isRecord } from './validate';

type Data = Record<string, unknown>;

export interface NormalizeResult {
  data: Data;
  notes: string[];
}

function firstDefined(source: Data, keys: string[]): unknown {
  for (const key of keys) if (source[key] !== undefined) return source[key];
  return undefined;
}

/** 列表字段：接受 `{items:[...]}` 包装、单个对象；`$state` 绑定与无法识别的形状原样保留。 */
export function unwrapList(value: unknown): unknown {
  if (Array.isArray(value)) return value;
  if (isRecord(value)) {
    if (typeof value.$state === 'string' || value.$literal !== undefined) return value;
    for (const key of ['items', 'list', 'entries', 'values']) if (Array.isArray(value[key])) return value[key];
    return [value];
  }
  if (typeof value === 'string' || typeof value === 'number') return [value];
  return value;
}

function pairItem(item: unknown, index: number): unknown {
  if (typeof item === 'string' || typeof item === 'number') return { label: String(item), value: '' };
  if (!isRecord(item)) return item;
  const label = firstDefined(item, ['label', 'key', 'name', 'title', 'metric']);
  const value = firstDefined(item, ['value', 'detail', 'text', 'count', 'amount']);
  if (label === undefined && value === undefined) return item;
  return {
    label: label === undefined ? `项 ${index + 1}` : String(label),
    value: value ?? '',
    ...(item.tone !== undefined ? { tone: item.tone } : {}),
  };
}

/** KeyValue / Chart 共用的 `{label,value}` 列表：兼容 `{items:[...]}`、`{key,value}`、`{name,value}` 与原始值。 */
export function normalizePairs(value: unknown): unknown {
  const list = unwrapList(value);
  return Array.isArray(list) ? list.map(pairItem) : value;
}

function normalizeSeries(value: unknown): unknown {
  const list = unwrapList(value);
  if (!Array.isArray(list)) return value;
  return list.map((item, index) => {
    const paired = pairItem(item, index);
    if (!isRecord(paired)) return paired;
    const raw = paired.value;
    const numeric = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    return typeof numeric === 'number' && Number.isFinite(numeric) ? { ...paired, value: numeric } : paired;
  });
}

function normalizeProgress(value: unknown): unknown {
  const list = unwrapList(value);
  if (!Array.isArray(list)) return value;
  return list.map((item, index) => {
    if (!isRecord(item)) return item;
    const label = firstDefined(item, ['label', 'title', 'name', 'key']);
    const amount = firstDefined(item, ['value', 'percent', 'done', 'current']);
    const max = firstDefined(item, ['max', 'total']);
    return {
      ...item,
      label: label === undefined ? `进度 ${index + 1}` : label,
      value: amount ?? (typeof max === 'number' ? max : 0),
      ...(max === undefined ? {} : { max }),
    };
  });
}

function normalizeListField(value: unknown): unknown {
  return unwrapList(value);
}

/** compare 的 rows：对象行按 columns 取值转为数组行；已有二维数组原样返回。 */
function normalizeRows(value: unknown, columns: unknown): unknown {
  const rows = unwrapList(value);
  if (!Array.isArray(rows) || !Array.isArray(columns) || columns.some((col) => typeof col !== 'string')) return rows;
  return rows.map((row) => {
    if (Array.isArray(row) || !isRecord(row)) return row;
    return columns.map((col) => row[col] ?? row[col.trim()] ?? '');
  });
}

/** 表单字段：`checkbox` 在组件里没有专用类型，降级为 text 并写入 value 提示。 */
function normalizeFields(value: unknown): unknown {
  const list = unwrapList(value);
  if (!Array.isArray(list)) return value;
  return list.map((field) => {
    if (!isRecord(field)) return field;
    const name = firstDefined(field, ['name', 'id', 'key']);
    const label = firstDefined(field, ['label', 'title']);
    const type = field.type === 'checkbox' ? 'text' : field.type;
    return {
      ...field,
      ...(name === undefined ? {} : { name }),
      ...(label === undefined && name !== undefined ? { label: name } : {}),
      ...(type === undefined ? {} : { type }),
    };
  });
}

/** 逐个 recipe 归一化；返回新对象与改动说明（notes 会随结果返回，便于模型理解发生了什么）。 */
export function normalizeData(recipe: string, raw: Data): NormalizeResult {
  const data: Data = { ...raw };
  const notes: string[] = [];
  const rewrite = (key: string, next: unknown, note: string) => {
    if (next !== undefined && next !== raw[key]) {
      data[key] = next;
      if (JSON.stringify(next) !== JSON.stringify(raw[key])) notes.push(note);
    }
  };
  switch (recipe) {
    case 'dashboard':
      rewrite('metrics', normalizePairs(raw.metrics), 'metrics 已归一化为 [{label,value}] 数组');
      rewrite('progress', normalizeProgress(raw.progress), 'progress 已归一化为进度对象数组');
      rewrite('items', normalizeListField(raw.items), 'items 已解包为数组');
      break;
    case 'chart':
      rewrite('series', normalizeSeries(raw.series), 'series 已归一化为 [{label,value}] 数值数组');
      rewrite('summary', normalizePairs(raw.summary), 'summary 已归一化为 [{label,value}] 数组');
      break;
    case 'compare':
      rewrite('columns', normalizeListField(raw.columns), 'columns 已解包为数组');
      rewrite('rows', normalizeRows(raw.rows, raw.columns), 'rows 已归一化为与 columns 对齐的二维数组');
      break;
    case 'timeline':
    case 'sources':
    case 'plan':
      rewrite('items', normalizeListField(raw.items), 'items 已解包为数组');
      if (recipe === 'plan') rewrite('progress', normalizeProgress(raw.progress), 'progress 已归一化为进度对象数组');
      break;
    case 'review':
      rewrite('files', normalizeListField(raw.files), 'files 已解包为数组');
      break;
    case 'form':
      rewrite('fields', normalizeFields(raw.fields), 'fields 已归一化为 [{name,label,type,...}] 数组');
      break;
    default:
      break;
  }
  return { data, notes };
}

export interface FormActionResult {
  data: Data;
  actions?: unknown[];
  notes: string[];
}

const ACTION_ID = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;

function pickActionId(preferred: unknown, actions: unknown[]): string {
  const used = new Set(actions.map((item) => (isRecord(item) && typeof item.id === 'string' ? item.id : '')));
  const candidates = [
    typeof preferred === 'string' && ACTION_ID.test(preferred.trim()) ? preferred.trim() : '',
    'submit',
    'form_submit',
    'confirm',
  ];
  for (const id of candidates) if (id && !used.has(id)) return id;
  return 'submit_2';
}

/** form recipe 没给可用 prompt 动作时自动补一个提交动作，避免“表单不可提交”。 */
export function ensureFormAction(data: Data, actions: unknown): FormActionResult {
  const list = Array.isArray(actions) ? [...actions] : [];
  const preferred = data.actionId;
  if (typeof preferred === 'string' && list.some((item) => isRecord(item) && item.id === preferred && item.kind === 'prompt')) {
    return { data, actions: list, notes: [] };
  }
  const id = pickActionId(preferred, list);
  const label = typeof data.submitLabel === 'string' && data.submitLabel.trim() ? data.submitLabel.trim() : '提交';
  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : '';
  const text = title ? `表单提交：${title}` : '表单提交：请按以下内容继续';
  list.push({ id, kind: 'prompt', label, text });
  const notes = [
    preferred ? `actionId ${String(preferred)} 没有对应 prompt 动作，已改为 ${id} 并自动补 submit 动作` : `已自动补提交动作 ${id}`,
  ];
  return { data: { ...data, actionId: id }, actions: list, notes };
}
