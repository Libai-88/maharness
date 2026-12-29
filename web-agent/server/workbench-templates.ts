import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ItemError, type PersonalItem, type PersonalItems } from './host/adapters/items';

export interface TemplateTaskSpec {
  title: string;
  note?: string;
  prio?: number;
  offsetDays: number;
  dueTime?: string;
  relativeBlockers: number[];
}

export interface ItemTemplate {
  id: string;
  name: string;
  description?: string;
  timeZone: string;
  tasks: TemplateTaskSpec[];
  createdAt: number;
  updatedAt: number;
}

export interface DueReminderItem {
  item: PersonalItem;
  dueAt: number;
  overdueMinutes: number;
  level: 'info' | 'warning' | 'critical';
  state: 'dueSoon' | 'overdue';
}

interface PersistedExtras {
  templates: Record<string, ItemTemplate[]>;
  snoozes: Record<string, Record<string, number>>;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function fail(status: number, code: string, message: string): never {
  throw new ItemError(status, code, message);
}

export function assertTimeZone(tz: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0));
  } catch {
    fail(400, 'INVALID_TIMEZONE', `时区无效：${tz}`);
  }
}

function dateInZone(now: number, timeZone: string): string {
  assertTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(
    new Date(now),
  );
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function utcDayNum(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function addDaysToDate(date: string, days: number): string {
  if (!DATE_RE.test(date)) fail(400, 'INVALID_DATE', '基准日期须为 YYYY-MM-DD');
  return new Date(utcDayNum(date) + days * 86_400_000).toISOString().slice(0, 10);
}

function diffDays(fromDate: string, toDate: string): number {
  return Math.round((utcDayNum(toDate) - utcDayNum(fromDate)) / 86_400_000);
}

/** 解析带 IANA 时区的本地日期+HH:mm 为 UTC 毫秒时间戳；DST 春季跳变顺移、秋季重复取较早一次。 */
export function zonedDateTimeToUtc(date: string, hm: string, timeZone: string): number {
  assertTimeZone(timeZone);
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = hm.split(':').map(Number);
  const target = Date.UTC(y, m - 1, d, h, min);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(guess));
    const v = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
    const rendered = Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute);
    if (rendered === target) break;
    guess += target - rendered;
  }
  return guess;
}

/** Kahn 拓扑排序：返回依赖在前的顺序；有环返回 null。 */
export function topoOrderIds(nodes: Array<{ id: string; blockedBy: string[] }>): string[] | null {
  const ids = new Set(nodes.map((n) => n.id));
  const indegree = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const dependents = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const n of nodes) {
    for (const dep of Array.isArray(n.blockedBy) ? n.blockedBy : []) {
      if (!ids.has(dep)) continue;
      indegree.set(n.id, (indegree.get(n.id) ?? 0) + 1);
      dependents.set(dep, [...(dependents.get(dep) ?? []), n.id]);
    }
  }
  const queue = [...indegree.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  const order: string[] = [];
  while (queue.length) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const next of dependents.get(cur) ?? []) {
      const deg = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  return order.length === nodes.length ? order : null;
}

function blockersOf(raw: unknown, idx: number, total: number): number[] {
  const list = Array.isArray(raw) ? [...new Set(raw.map(Number))] : [];
  if (list.length > 8) fail(400, 'INVALID_TEMPLATE', '单个事项最多 8 个前置依赖');
  for (const b of list) {
    if (!Number.isInteger(b) || b < 0 || b >= total || b === idx) fail(400, 'INVALID_TEMPLATE', '模板内部依赖下标越界或自引用');
  }
  return list;
}

function sanitizeOneTemplateTask(raw: unknown, idx: number, total: number): TemplateTaskSpec {
  const item = raw as Partial<TemplateTaskSpec>;
  const title = String(item?.title ?? '')
    .trim()
    .slice(0, 200);
  if (!title) fail(400, 'INVALID_TEMPLATE', `第 ${idx + 1} 个子任务标题不能为空`);
  const offsetDays = Number(item.offsetDays ?? 0);
  if (!Number.isInteger(offsetDays) || offsetDays < -365 || offsetDays > 3650) fail(400, 'INVALID_TEMPLATE', 'offsetDays 须为 -365..3650');
  const prio = Number(item.prio ?? 3);
  if (![1, 2, 3, 4].includes(prio)) fail(400, 'INVALID_TEMPLATE', '优先级 prio 须为 1-4');
  if (item.dueTime && !HM_RE.test(String(item.dueTime))) fail(400, 'INVALID_TEMPLATE', 'dueTime 须为 HH:mm');
  return {
    title,
    note: item.note ? String(item.note).slice(0, 2000) : undefined,
    prio,
    offsetDays,
    dueTime: item.dueTime ? String(item.dueTime) : undefined,
    relativeBlockers: blockersOf(item.relativeBlockers, idx, total),
  };
}

function sanitizeTemplateTasks(input: unknown): TemplateTaskSpec[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 30) fail(400, 'INVALID_TEMPLATE', '模板须包含 1-30 个子任务');
  const tasks = input.map((raw, idx) => sanitizeOneTemplateTask(raw, idx, input.length));
  const order = topoOrderIds(tasks.map((t, idx) => ({ id: String(idx), blockedBy: t.relativeBlockers.map(String) })));
  if (!order) fail(400, 'DEPENDENCY_CYCLE', '模板内部依赖存在循环');
  return order.map((id) => tasks[Number(id)]!);
}

function asPlainRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function isPersistedTemplate(value: unknown): value is ItemTemplate {
  const tpl = value as ItemTemplate | null;
  const okTask = (s: TemplateTaskSpec) => !!s && typeof s === 'object' && typeof s.title === 'string';
  return !!tpl && typeof tpl.id === 'string' && Array.isArray(tpl.tasks) && tpl.tasks.every(okTask);
}

export class WorkbenchTemplateStore {
  readonly file: string;
  private cached?: PersistedExtras;

  constructor(rootDir: string) {
    this.file = path.join(rootDir, 'data', 'workbench-governance.json');
  }

  private read(): PersistedExtras {
    if (this.cached) return this.cached;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      parsed = null;
    }
    const root = asPlainRecord(parsed);
    const templates: Record<string, ItemTemplate[]> = {};
    for (const [tenant, list] of Object.entries(asPlainRecord(root.templates))) {
      if (!Array.isArray(list)) continue;
      const valid = list.filter(isPersistedTemplate);
      if (valid.length) templates[tenant] = valid;
    }
    const snoozes: Record<string, Record<string, number>> = {};
    for (const [tenant, value] of Object.entries(asPlainRecord(root.snoozes))) {
      if (value && typeof value === 'object' && !Array.isArray(value)) snoozes[tenant] = value as Record<string, number>;
    }
    this.cached = { templates, snoozes };
    return this.cached;
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.read(), null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  listTemplates(tenant: string): ItemTemplate[] {
    return this.read().templates[tenant] ?? [];
  }

  getTemplate(tenant: string, id: string): ItemTemplate {
    const found = this.listTemplates(tenant).find((t) => t.id === id);
    if (!found) fail(404, 'TEMPLATE_NOT_FOUND', '任务模板不存在');
    return found;
  }

  saveTemplate(tenant: string, input: Record<string, unknown>): ItemTemplate {
    const data = this.read();
    const existing = typeof input.id === 'string' ? data.templates[tenant]?.find((t) => t.id === input.id) : undefined;
    const name = String(input.name ?? existing?.name ?? '')
      .trim()
      .slice(0, 80);
    if (!name) fail(400, 'INVALID_TEMPLATE', '模板名称不能为空');
    const timeZone = String(input.timeZone ?? existing?.timeZone ?? 'UTC');
    assertTimeZone(timeZone);
    const tpl: ItemTemplate = {
      id: existing?.id ?? randomUUID(),
      name,
      description: String(input.description ?? existing?.description ?? '').slice(0, 300) || undefined,
      timeZone,
      tasks: sanitizeTemplateTasks(input.tasks),
      createdAt: existing?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
    };
    const list = data.templates[tenant] ?? [];
    data.templates[tenant] = existing ? list.map((t) => (t.id === tpl.id ? tpl : t)) : [tpl, ...list].slice(0, 100);
    this.save();
    return tpl;
  }

  createTemplateFromItems(
    tenant: string,
    nameInput: unknown,
    itemIdsInput: unknown,
    items: PersonalItem[],
    timeZone: string,
  ): ItemTemplate {
    const name = String(nameInput ?? '')
      .trim()
      .slice(0, 80);
    if (!name) fail(400, 'INVALID_TEMPLATE', '模板名称不能为空');
    if (!Array.isArray(itemIdsInput) || !itemIdsInput.length || itemIdsInput.length > 50)
      fail(400, 'INVALID_TEMPLATE', '请选择 1-50 个事项生成模板');
    assertTimeZone(timeZone);
    const selectedSet = new Set(itemIdsInput.map(String));
    const selected = items.filter((i) => selectedSet.has(i.id) && i.lifecycle !== 'archived');
    if (!selected.length) fail(400, 'INVALID_TEMPLATE', '所选事项不存在或均已归档');
    const idMap = new Map(selected.map((i) => [i.id, true]));
    const order = topoOrderIds(selected.map((i) => ({ id: i.id, blockedBy: (i.blockedBy ?? []).filter((b) => idMap.has(b)) })));
    if (!order) fail(400, 'DEPENDENCY_CYCLE', '所选事项存在循环依赖');
    const pos = new Map(order.map((id, idx) => [id, idx]));
    const byId = new Map(selected.map((i) => [i.id, i]));
    const baseDate = dateInZone(Date.now(), timeZone);
    const tasks: TemplateTaskSpec[] = order.map((id) => {
      const item = byId.get(id)!;
      return {
        title: item.title,
        note: item.note || undefined,
        prio: Number(item.prio) || 3,
        offsetDays: item.due && DATE_RE.test(item.due) ? diffDays(baseDate, item.due) : 0,
        dueTime: item.dueTime || undefined,
        relativeBlockers: (item.blockedBy ?? []).filter((b) => pos.has(b)).map((b) => pos.get(b)!),
      };
    });
    return this.saveTemplate(tenant, { name, timeZone, tasks, description: `由 ${tasks.length} 个现有事项提取（保留内部依赖拓扑）` });
  }

  deleteTemplate(tenant: string, id: string): boolean {
    const data = this.read();
    const list = data.templates[tenant] ?? [];
    const next = list.filter((t) => t.id !== id);
    if (next.length === list.length) return false;
    data.templates[tenant] = next;
    this.save();
    return true;
  }

  snoozeMap(tenant: string, now: number): Record<string, number> {
    const data = this.read();
    const raw = data.snoozes[tenant] ?? {};
    const active = Object.fromEntries(Object.entries(raw).filter(([, until]) => until > now));
    if (Object.keys(active).length !== Object.keys(raw).length) {
      data.snoozes[tenant] = active;
      this.save();
    }
    return active;
  }

  snooze(
    tenant: string,
    itemId: string,
    minutes: number,
    items: PersonalItem[],
    now = Date.now(),
  ): { itemId: string; snoozeUntil: number } {
    if (!items.some((i) => i.id === itemId)) fail(404, 'ITEM_NOT_FOUND', '事项不存在');
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) fail(400, 'INVALID_SNOOZE', '稍后提醒分钟数须为 1-1440');
    const until = now + minutes * 60_000;
    const data = this.read();
    data.snoozes[tenant] = { ...(data.snoozes[tenant] ?? {}), [itemId]: until };
    this.save();
    return { itemId, snoozeUntil: until };
  }
}

export function applyTemplate(
  svc: PersonalItems,
  store: WorkbenchTemplateStore,
  tenant: string,
  templateId: string,
  body: Record<string, unknown>,
): { items: PersonalItem[] } {
  const tpl = store.getTemplate(tenant, templateId);
  const timeZone = typeof body.timeZone === 'string' && body.timeZone ? body.timeZone : tpl.timeZone;
  assertTimeZone(timeZone);
  const baseDate = typeof body.baseDate === 'string' && body.baseDate ? body.baseDate : dateInZone(Date.now(), timeZone);
  if (!DATE_RE.test(baseDate)) fail(400, 'INVALID_DATE', 'baseDate 须为 YYYY-MM-DD');
  const batchId = randomUUID();
  const created = tpl.tasks.map((spec, idx) =>
    svc.create(tenant, {
      title: spec.title,
      note: spec.note ?? '',
      prio: spec.prio ?? 3,
      due: addDaysToDate(baseDate, Number.isFinite(spec.offsetDays) ? spec.offsetDays : 0),
      dueTime: spec.dueTime ?? '',
      timeZone,
      operationId: `tpl-${batchId}-${idx}`,
    }),
  );
  const result = created.map((item, idx) => {
    const spec = tpl.tasks[idx];
    const rawDeps = Array.isArray(spec?.relativeBlockers) ? spec.relativeBlockers : [];
    const deps = rawDeps
      .filter((depIdx) => Number.isInteger(depIdx) && depIdx >= 0 && depIdx < created.length && depIdx !== idx)
      .map((depIdx) => created[depIdx]?.id)
      .filter((id): id is string => !!id);
    return deps.length ? svc.update(tenant, item.id, item.revision, { blockedBy: [...new Set(deps)] }) : item;
  });
  return { items: result };
}

export function computeDueReminders(
  items: PersonalItem[],
  now: number,
  timeZone: string,
  snoozes: Record<string, number>,
): {
  items: DueReminderItem[];
  counts: { total: number; overdue: number; critical: number; dueSoon: number };
  timeZone: string;
  generatedAt: number;
} {
  assertTimeZone(timeZone);
  const today = dateInZone(now, timeZone);
  const rows: DueReminderItem[] = [];
  for (const item of items) {
    if (!['todo', 'review'].includes(item.lifecycle) || !item.due || !DATE_RE.test(item.due)) continue;
    if ((snoozes[item.id] ?? 0) > now) continue;
    const hasTime = Boolean(item.dueTime && HM_RE.test(item.dueTime));
    const tz = item.timeZone || timeZone;
    const dueAt = hasTime ? zonedDateTimeToUtc(item.due, item.dueTime!, tz) : zonedDateTimeToUtc(item.due, '23:59', tz);
    const overdue = hasTime ? now > dueAt : item.due < today;
    if (overdue) {
      const anchor = hasTime ? dueAt : zonedDateTimeToUtc(item.due, '09:00', timeZone);
      const overdueMinutes = Math.max(1, Math.floor((now - anchor) / 60_000));
      rows.push({ item, dueAt, overdueMinutes, level: overdueMinutes >= 60 ? 'critical' : 'warning', state: 'overdue' });
    } else if (dueAt - now <= 30 * 60_000) {
      rows.push({ item, dueAt, overdueMinutes: 0, level: 'info', state: 'dueSoon' });
    }
  }
  const rank = { critical: 0, warning: 1, info: 2 };
  rows.sort((a, b) => rank[a.level] - rank[b.level] || a.dueAt - b.dueAt);
  return {
    items: rows,
    counts: {
      total: rows.length,
      overdue: rows.filter((r) => r.state === 'overdue').length,
      critical: rows.filter((r) => r.level === 'critical').length,
      dueSoon: rows.filter((r) => r.state === 'dueSoon').length,
    },
    timeZone,
    generatedAt: now,
  };
}
