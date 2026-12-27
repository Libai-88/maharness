import { ItemError, type PersonalItem, type PersonalItems } from './host/adapters/items';
import { topoOrderIds } from './workbench-templates';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function fail(status: number, code: string, message: string): never {
  throw new ItemError(status, code, message);
}

export function archiveProjectCascade(svc: PersonalItems, tenant: string, projectId: string, body: Record<string, unknown>) {
  const project = svc.workspace(tenant).data.projects.find((p) => p.id === projectId);
  if (!project) fail(404, 'ITEM_NOT_FOUND', '项目不存在');
  if (body.expectedUpdatedAt !== undefined && Number(body.expectedUpdatedAt) !== project.updatedAt) {
    fail(409, 'VERSION_CONFLICT', '项目已变化，请刷新后重试');
  }
  const archiveItems = body.archiveItems !== undefined ? Boolean(body.archiveItems) : true;
  const related = svc.list(tenant).filter((i) => i.pid === projectId && i.lifecycle !== 'archived');
  const active = related.filter((i) => i.lifecycle !== 'done');
  if (!archiveItems && active.length) {
    fail(409, 'PROJECT_HAS_ACTIVE_ITEMS', `项目下仍有 ${active.length} 个未完成任务，需开启联动归档或先处理后再归档`);
  }
  const updatedProject = project.status === 'done' ? project : svc.updateProject(tenant, projectId, project.updatedAt, { status: 'done' });
  const archivedIds: string[] = [];
  if (archiveItems) {
    for (const item of related) {
      const fresh = svc.get(tenant, item.id);
      if (fresh.lifecycle === 'archived') continue;
      svc.update(tenant, fresh.id, fresh.revision, { lifecycle: 'archived' });
      archivedIds.push(item.id);
    }
  }
  return { project: updatedProject, archivedItemIds: archivedIds, archivedCount: archivedIds.length };
}

interface ParsedBatch {
  byId: Map<string, PersonalItem>;
  patches: Map<string, Record<string, unknown>>;
}

function parseBlockerPatch(raw: Record<string, unknown>, old: PersonalItem, byId: Map<string, PersonalItem>): string[] | undefined {
  const add = Array.isArray(raw.addBlockers) ? raw.addBlockers.map(String) : [];
  const remove = Array.isArray(raw.removeBlockers) ? raw.removeBlockers.map(String) : [];
  if (!add.length && !remove.length) return undefined;
  const merged = [...new Set([...(old.blockedBy ?? []).filter((b) => !remove.includes(b)), ...add])];
  if (merged.length > 8) fail(400, 'INVALID_DEPENDENCY', `事项「${old.title.slice(0, 20)}」前置依赖不能超过 8 个`);
  for (const dep of merged) {
    if (dep === old.id) fail(400, 'DEPENDENCY_CYCLE', '事项不能依赖自身');
    if (!byId.has(dep)) fail(400, 'UNKNOWN_BLOCKER', '前置依赖事项不存在');
  }
  return merged;
}

function parseOneEntry(raw: Record<string, unknown>, byId: Map<string, PersonalItem>, seen: Set<string>) {
  const id = String(raw?.id ?? '');
  const old = byId.get(id);
  if (!old || seen.has(id)) fail(404, 'ITEM_NOT_FOUND', `事项不存在或在批次中重复：${id.slice(0, 12)}`);
  seen.add(id);
  if (Number(raw.revision) !== old.revision) fail(409, 'VERSION_CONFLICT', `事项已变化（${old.title.slice(0, 20)}），请刷新后重试`);
  const patch: Record<string, unknown> = {};
  const blockers = parseBlockerPatch(raw, old, byId);
  if (blockers) patch.blockedBy = blockers;
  if (raw.lifecycle !== undefined) {
    if (!['todo', 'review', 'done', 'archived'].includes(String(raw.lifecycle))) fail(400, 'INVALID_ITEM', 'lifecycle 取值无效');
    patch.lifecycle = raw.lifecycle;
  }
  if (raw.due !== undefined) {
    if (raw.due !== '' && !DATE_RE.test(String(raw.due))) fail(400, 'INVALID_DATE', 'due 须为 YYYY-MM-DD');
    patch.due = raw.due;
  }
  if (raw.pid !== undefined) patch.pid = String(raw.pid);
  if (!Object.keys(patch).length) fail(400, 'INVALID_BATCH', `事项 ${id.slice(0, 8)} 未提供任何可更新字段`);
  return { id, patch };
}

function assertSimulatedSafe(tasks: PersonalItem[], parsed: ParsedBatch): void {
  const simulated = tasks.map((t) => ({ ...t, ...(parsed.patches.get(t.id) ?? {}) }));
  const simMap = new Map(simulated.map((t) => [t.id, t]));
  const order = topoOrderIds(simulated.map((t) => ({ id: t.id, blockedBy: t.blockedBy ?? [] })));
  if (!order) fail(409, 'DEPENDENCY_CYCLE', '批量修改会引入循环依赖，已整批拒绝');
  for (const [id, patch] of parsed.patches) {
    const sim = simMap.get(id)!;
    const old = parsed.byId.get(id)!;
    if (patch.lifecycle === 'done' && old.lifecycle !== 'done') {
      const unfinished = (sim.blockedBy ?? []).some((b) => !['done', 'archived'].includes(simMap.get(b)?.lifecycle ?? ''));
      if (unfinished) fail(409, 'ITEM_BLOCKED', `事项「${sim.title.slice(0, 20)}」存在未完成的前置任务，无法完成`);
    }
  }
}

/** 全图预检（版本、未知依赖、≤8 上限、环检测、阻塞完成）全部通过后才写入，整批全有或全无。 */
export function batchEditDependencies(
  svc: PersonalItems,
  tenant: string,
  updatesInput: unknown,
): { updated: PersonalItem[]; count: number } {
  if (!Array.isArray(updatesInput) || !updatesInput.length || updatesInput.length > 50)
    fail(400, 'INVALID_BATCH', '批量更新列表须为 1-50 项');
  const tasks = svc.list(tenant);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const patches = new Map<string, Record<string, unknown>>();
  for (const raw of updatesInput as Record<string, unknown>[]) {
    const entry = parseOneEntry(raw, byId, seen);
    patches.set(entry.id, entry.patch);
  }
  assertSimulatedSafe(tasks, { byId, patches });
  const updated: PersonalItem[] = [];
  for (const [id, patch] of patches) {
    const fresh = svc.get(tenant, id);
    updated.push(svc.update(tenant, id, fresh.revision, patch));
  }
  return { updated, count: updated.length };
}
