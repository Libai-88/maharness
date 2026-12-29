/**
 * 本地 Prompt 模板工作台（对标 LibreChat Prompt Templates 与 MCP Inspector prompt 调试）。
 * 支持变量声明、{{var}} 预览渲染、标签/收藏筛选、导入导出与冲突合并（skip/overwrite/rename）。
 * 模板内容仅在用户显式调用或复制时进入会话，绝不自动执行其中指令。
 */

export interface PromptTemplateArg {
  name: string;
  description?: string;
  required?: boolean;
  default?: string;
}

export interface PromptTemplate {
  id: string;
  title: string;
  description: string;
  content: string;
  tags: string[];
  arguments: PromptTemplateArg[];
  favorite: boolean;
  useCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PromptTemplateStoreLike {
  read(name: string): string | null;
  write(name: string, data: string): void;
  remove?(name: string): void;
}

export interface PromptTemplateExportBundle {
  kind: 'maharness.mcp-prompt-templates';
  version: 1;
  exportedAt: number;
  templates: PromptTemplate[];
}

export type ImportConflictStrategy = 'skip' | 'overwrite' | 'rename';

const STORE_KEY = 'mcp-prompt-templates.json';
const MAX_TEMPLATES = 200;
const MAX_CONTENT_CHARS = 32 * 1024;
const VAR_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]{1,40})\s*\}\}/g;

export function extractTemplateVariables(content: string): string[] {
  const found = new Set<string>();
  for (const match of String(content ?? '').matchAll(VAR_PATTERN)) found.add(match[1]);
  return Array.from(found).sort();
}

export function renderTemplateContent(
  content: string,
  values: Record<string, unknown>,
  declared: PromptTemplateArg[] = [],
): {
  text: string;
  missing: string[];
} {
  const defaults = new Map(declared.filter((a) => a.default !== undefined).map((a) => [a.name, a.default as string]));
  const missing = new Set<string>();
  const text = String(content ?? '').replace(VAR_PATTERN, (_full, name: string) => {
    const provided = values?.[name];
    const candidate = provided !== undefined && provided !== '' ? String(provided).slice(0, 4000) : defaults.get(name);
    if (candidate === undefined) {
      const isRequired = declared.find((a) => a.name === name)?.required !== false;
      if (isRequired) missing.add(name);
      return `{{${name}}}`;
    }
    return candidate;
  });
  return { text, missing: Array.from(missing).sort() };
}

function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.map((t) => String(t).trim().slice(0, 24)).filter(Boolean))).slice(0, 12);
}

function cleanSingleArg(item: unknown): PromptTemplateArg | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as Record<string, unknown>;
  const name = String(r.name ?? '').trim();
  if (!/^[a-zA-Z0-9_.-]{1,40}$/.test(name)) return null;
  const arg: PromptTemplateArg = { name, required: r.required !== false };
  if (typeof r.description === 'string' && r.description.trim()) arg.description = r.description.trim().slice(0, 120);
  if (typeof r.default === 'string') arg.default = r.default.slice(0, 2000);
  return arg;
}

function cleanArgs(raw: unknown, content: string): PromptTemplateArg[] {
  const declared: PromptTemplateArg[] = [];
  for (const item of Array.isArray(raw) ? raw.slice(0, 30) : []) {
    const arg = cleanSingleArg(item);
    if (arg && !declared.some((a) => a.name === arg.name)) declared.push(arg);
  }
  const known = new Set(declared.map((a) => a.name));
  for (const varName of extractTemplateVariables(content)) {
    if (!known.has(varName)) declared.push({ name: varName, required: true });
  }
  return declared;
}

function pick<T>(value: unknown, fallback: T): T {
  return value === undefined ? fallback : (value as T);
}

function cleanStr(value: unknown, fallback: string, maxLen: number): string {
  return String(value).trim().slice(0, maxLen) || fallback;
}

function isValidTemplateId(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(v);
}

function sanitizeInput(input: unknown, base?: PromptTemplate, keepInputId = false): PromptTemplate {
  const b = (input ?? {}) as Record<string, unknown>;
  const content = String(pick(b.content, base?.content ?? '')).trim();
  if (!content || content.length > MAX_CONTENT_CHARS) {
    throw Object.assign(new Error(`模板内容不能为空且不超过 ${MAX_CONTENT_CHARS} 字符`), { code: 'INVALID_PROMPT_TEMPLATE' });
  }
  const title = cleanStr(pick(b.title, base?.title), '', 80);
  if (!title) throw Object.assign(new Error('模板标题不能为空'), { code: 'INVALID_PROMPT_TEMPLATE' });
  const now = Date.now();
  return {
    id: keepInputId && isValidTemplateId(b.id) ? b.id : (base?.id ?? `pt_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`),
    title,
    description: String(pick(b.description, base?.description ?? ''))
      .trim()
      .slice(0, 240),
    content,
    tags: cleanTags(pick(b.tags, base?.tags)),
    arguments: cleanArgs(pick(b.arguments, base?.arguments), content),
    favorite: Boolean(pick(b.favorite, base?.favorite ?? false)),
    useCount: base?.useCount ?? 0,
    createdAt: base?.createdAt ?? now,
    updatedAt: now,
  };
}

type MergeKey = 'added' | 'overwritten' | 'skipped' | 'renamed';

function mergeOneTemplate(all: PromptTemplate[], clean: PromptTemplate, strategy: ImportConflictStrategy): MergeKey {
  const byId = all.findIndex((t) => t.id === clean.id);
  const existingIdx = byId >= 0 ? byId : all.findIndex((t) => t.title === clean.title);
  if (existingIdx >= 0) {
    if (strategy === 'skip') return 'skipped';
    if (strategy === 'overwrite') {
      all[existingIdx] = { ...clean, id: all[existingIdx].id, createdAt: all[existingIdx].createdAt };
      return 'overwritten';
    }
    if (all.length >= MAX_TEMPLATES) return 'skipped';
    const uniqueId = `${clean.id}_copy_${Math.random().toString(36).slice(2, 5)}`;
    all.push({ ...clean, id: uniqueId, title: `${clean.title}（导入副本）` });
    return 'renamed';
  }
  if (all.length >= MAX_TEMPLATES) return 'skipped';
  all.push(clean);
  return 'added';
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeStoredTemplate(item: unknown, index: number): PromptTemplate | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as Record<string, unknown>;
  const title = typeof r.title === 'string' ? r.title.trim().slice(0, 80) : '';
  const content = typeof r.content === 'string' ? r.content.trim().slice(0, MAX_CONTENT_CHARS) : '';
  if (!title || !content) return null;
  const now = Date.now();
  return {
    id: isValidTemplateId(r.id) ? r.id : `pt_stored_${index}`,
    title,
    description: typeof r.description === 'string' ? r.description.trim().slice(0, 240) : '',
    content,
    tags: cleanTags(r.tags),
    arguments: cleanArgs(r.arguments, content),
    favorite: Boolean(r.favorite),
    useCount: finiteOr(r.useCount, 0),
    createdAt: finiteOr(r.createdAt, now),
    updatedAt: finiteOr(r.updatedAt, now),
  };
}

export class PromptTemplateLibrary {
  constructor(private readonly storage: PromptTemplateStoreLike) {}

  list(filter?: { query?: string; tag?: string; favorite?: boolean }): PromptTemplate[] {
    const q = String(filter?.query ?? '')
      .trim()
      .toLowerCase();
    const tag = String(filter?.tag ?? '').trim();
    return this.readAll()
      .filter((t) => (filter?.favorite === undefined ? true : t.favorite === filter.favorite))
      .filter((t) => (!tag ? true : t.tags.includes(tag)))
      .filter((t) => (!q ? true : `${t.title} ${t.description} ${t.content} ${t.tags.join(' ')}`.toLowerCase().includes(q)))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt - a.updatedAt);
  }

  create(input: unknown): PromptTemplate {
    const all = this.readAll();
    if (all.length >= MAX_TEMPLATES) throw Object.assign(new Error(`模板数量已达上限（${MAX_TEMPLATES}）`), { code: 'TEMPLATE_QUOTA' });
    const item = sanitizeInput(input);
    all.push(item);
    this.persist(all);
    return item;
  }

  update(id: string, input: unknown): PromptTemplate {
    const all = this.readAll();
    const idx = all.findIndex((t) => t.id === id);
    if (idx < 0) throw Object.assign(new Error('模板不存在'), { code: 'TEMPLATE_NOT_FOUND' });
    const next = sanitizeInput(input, all[idx]);
    all[idx] = next;
    this.persist(all);
    return next;
  }

  delete(id: string): boolean {
    const all = this.readAll();
    const next = all.filter((t) => t.id !== id);
    if (next.length === all.length) return false;
    this.persist(next);
    return true;
  }

  render(id: string, values: Record<string, unknown> = {}): { text: string; missing: string[] } {
    const item = this.readAll().find((t) => t.id === id);
    if (!item) throw Object.assign(new Error('模板不存在'), { code: 'TEMPLATE_NOT_FOUND' });
    const result = renderTemplateContent(item.content, values, item.arguments);
    if (!result.missing.length) {
      this.persist(this.readAll().map((t) => (t.id === id ? { ...t, useCount: t.useCount + 1 } : t)));
    }
    return result;
  }

  exportBundle(): PromptTemplateExportBundle {
    return { kind: 'maharness.mcp-prompt-templates', version: 1, exportedAt: Date.now(), templates: this.readAll() };
  }

  importBundle(
    input: unknown,
    strategy: ImportConflictStrategy = 'skip',
  ): { added: number; overwritten: number; skipped: number; renamed: number } {
    if (!input || typeof input !== 'object') throw Object.assign(new Error('导入内容不是有效对象'), { code: 'INVALID_BUNDLE' });
    const rawList = (input as { templates?: unknown }).templates;
    if (!Array.isArray(rawList)) throw Object.assign(new Error('导入 JSON 缺少 templates 数组'), { code: 'INVALID_BUNDLE' });
    if (!['skip', 'overwrite', 'rename'].includes(strategy)) {
      throw Object.assign(new Error('冲突策略必须是 skip / overwrite / rename'), { code: 'INVALID_BUNDLE' });
    }
    const all = this.readAll();
    const stats = { added: 0, overwritten: 0, skipped: 0, renamed: 0 };
    for (const raw of rawList.slice(0, MAX_TEMPLATES)) {
      let clean: PromptTemplate;
      try {
        clean = sanitizeInput(raw, undefined, true);
      } catch {
        stats.skipped += 1;
        continue;
      }
      stats[mergeOneTemplate(all, clean, strategy)] += 1;
    }
    this.persist(all);
    return stats;
  }

  private readAll(): PromptTemplate[] {
    try {
      const raw = this.storage.read(STORE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as { templates?: unknown } | null;
      if (!Array.isArray(parsed?.templates)) return [];
      const result: PromptTemplate[] = [];
      for (const item of parsed.templates.slice(0, MAX_TEMPLATES)) {
        const clean = normalizeStoredTemplate(item, result.length);
        if (clean && !result.some((t) => t.id === clean.id)) result.push(clean);
      }
      return result;
    } catch {
      return [];
    }
  }

  private persist(items: PromptTemplate[]): void {
    this.storage.write(STORE_KEY, JSON.stringify({ version: 1, templates: items }, null, 2));
  }
}
