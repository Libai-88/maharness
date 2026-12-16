/**
 * core/present/semantics.ts —— recipe 级语义校验（compile 之后的第二道门）。
 *
 * 只检查字面量数据；`$state` / `$literal` 绑定跳过（由前端在真实 state 上求值）。
 * 每条错误都以 `code: 人话 + 修复示例` 返回，保留 code 供测试与 explain 使用。
 */
import type { RecipeId } from './recipes';
import { isRecord } from './validate';

type Data = Record<string, unknown>;

const FIELD_TYPES = new Set(['text', 'textarea', 'select', 'radio', 'range']);

function bound(value: unknown): boolean {
  return isRecord(value) && (typeof value.$state === 'string' || value.$literal !== undefined);
}

function pairIssues(code: string, label: string, value: unknown, example: string): string[] {
  if (bound(value)) return [];
  if (!Array.isArray(value) || value.length === 0) return [`${code}: ${label} 应为非空数组，例如 ${example}`];
  const bad = value.findIndex((item) => !isRecord(item) || typeof item.label !== 'string' || !item.label.trim());
  return bad >= 0 ? [`${code}: ${label}[${bad}] 缺少 label，例如 ${example}`] : [];
}

function rowIssues(code: string, label: string, value: unknown, example: string): string[] {
  if (bound(value)) return [];
  if (!Array.isArray(value) || value.length === 0) return [`${code}: ${label} 应为非空数组，例如 ${example}`];
  const bad = value.findIndex((item) => !isRecord(item) || typeof item.title !== 'string' || !item.title.trim());
  return bad >= 0 ? [`${code}: ${label}[${bad}] 缺少 title，例如 ${example}`] : [];
}

function dashboardIssues(data: Data): string[] {
  const issues: string[] = [];
  if (data.metrics === undefined && data.progress === undefined && data.items === undefined && data.note === undefined) {
    issues.push('empty_dashboard: dashboard 至少需要 metrics、progress、items 之一，例如 metrics:[{"label":"文件数","value":"12"}]');
  }
  issues.push(...pairIssues('bad_metrics', 'metrics', data.metrics, '[{"label":"文件数","value":"12"}]'));
  if (data.progress !== undefined && !bound(data.progress) && !isRecord(data.progress) && !Array.isArray(data.progress)) {
    issues.push('bad_progress: progress 应为 {label,value,max} 对象或数组，例如 {"label":"进度","value":2,"max":5}');
  }
  if (data.items !== undefined) issues.push(...rowIssues('bad_items', 'items', data.items, '[{"title":"下一步","detail":"..."}]'));
  return issues;
}

function compareIssues(data: Data): string[] {
  const issues: string[] = [];
  const { columns, rows } = data;
  if (
    !bound(columns) &&
    (!Array.isArray(columns) || columns.length === 0 || columns.some((col) => typeof col !== 'string' || !col.trim()))
  ) {
    issues.push('bad_columns: columns 应为非空字符串数组，例如 ["维度","方案 A","方案 B"]');
  }
  if (bound(rows)) return issues;
  if (!Array.isArray(rows) || rows.length === 0) {
    issues.push('bad_rows: rows 应为非空二维数组，例如 [["耗时","2 天","5 天"]]');
    return issues;
  }
  if (Array.isArray(columns) && !bound(columns)) {
    const bad = rows.findIndex((row) => !Array.isArray(row) || row.length !== columns.length);
    if (bad >= 0) issues.push(`bad_rows: rows[${bad}] 的列数与 columns（${columns.length}）不一致，每行必须同列数`);
  }
  return issues;
}

function chartIssues(data: Data): string[] {
  const issues = pairIssues('bad_series', 'series', data.series, '[{"label":"构建","value":1200}]');
  if (Array.isArray(data.series)) {
    const bad = data.series.findIndex((item) => isRecord(item) && (typeof item.value !== 'number' || !Number.isFinite(item.value)));
    if (bad >= 0) issues.push(`bad_series_value: series[${bad}].value 必须是数字（单位写在 unit），例如 {"label":"构建","value":1200}`);
  }
  issues.push(...pairIssues('bad_summary', 'summary', data.summary, '[{"label":"总计","value":"2000 ms"}]'));
  return issues;
}

function fieldIssues(field: unknown, index: number): string | undefined {
  if (!isRecord(field) || typeof field.name !== 'string' || !field.name.trim()) {
    return `bad_form_fields: fields[${index}] 缺少 name，例如 {"name":"scope","label":"范围","type":"text"}`;
  }
  if (field.type !== undefined && (typeof field.type !== 'string' || !FIELD_TYPES.has(field.type))) {
    return `bad_field_type: fields[${index}].type=${String(field.type)} 不支持；可用 text/textarea/select/radio/range`;
  }
  if ((field.type === 'select' || field.type === 'radio') && (!Array.isArray(field.options) || field.options.length === 0)) {
    return `bad_field_options: fields[${index}] 是 ${field.type}，必须带非空 options，例如 ["A","B"]`;
  }
  const { min, max } = field;
  if (field.type === 'range' && typeof min === 'number' && typeof max === 'number' && min >= max) {
    return `bad_field_range: fields[${index}] 的 min 必须小于 max`;
  }
  return undefined;
}

function formIssues(data: Data): string[] {
  const { fields } = data;
  if (bound(fields)) return [];
  if (!Array.isArray(fields) || fields.length === 0) {
    return ['bad_form_fields: fields 应为非空数组，例如 [{"name":"scope","label":"范围","type":"text"}]'];
  }
  const issues = fields.map(fieldIssues).filter((issue): issue is string => Boolean(issue));
  const names = fields.map((field) => (isRecord(field) && typeof field.name === 'string' ? field.name.trim() : ''));
  if (new Set(names).size !== names.length) issues.push('bad_form_fields: fields 的 name 不能重复');
  return issues;
}

function reviewIssues(data: Data): string[] {
  const issues: string[] = [];
  if (data.files === undefined && data.diff === undefined && data.summary === undefined && data.note === undefined) {
    issues.push('empty_review: review 至少需要 files、diff、summary 之一');
  }
  if (data.files !== undefined && !bound(data.files)) {
    if (!Array.isArray(data.files) || data.files.length === 0)
      issues.push('bad_files: files 应为非空数组，例如 [{"path":"src/a.ts","status":"modified"}]');
  }
  if (data.diff !== undefined && !bound(data.diff)) {
    if (!isRecord(data.diff) || !Array.isArray(data.diff.lines) || data.diff.lines.length === 0) {
      issues.push('bad_diff: diff 应为 {title?,lines:[{kind,text}]}，例如 {"lines":[{"kind":"add","text":"+ x"}]}');
    }
  }
  return issues;
}

/** 按 recipe 检查归一化后的字面量数据；绑定字段留给前端校验。 */
export function validateRecipeData(recipe: RecipeId, data: Data): string[] {
  switch (recipe) {
    case 'dashboard':
      return dashboardIssues(data);
    case 'compare':
      return compareIssues(data);
    case 'timeline':
      return rowIssues('bad_items', 'items', data.items, '[{"time":"09:00","title":"开始","status":"done"}]');
    case 'sources':
      return rowIssues('bad_items', 'items', data.items, '[{"title":"文档","href":"https://example.com"}]');
    case 'plan':
      return rowIssues('bad_items', 'items', data.items, '[{"title":"读取代码","done":true}]');
    case 'chart':
      return chartIssues(data);
    case 'review':
      return reviewIssues(data);
    case 'form':
      return formIssues(data);
    default:
      return [];
  }
}
