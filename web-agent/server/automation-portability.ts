import { randomUUID } from 'node:crypto';
import type { Store } from './db';
import type { AutomationDefinition } from './automations';
import { AutomationError } from './automation-errors';
import {
  AUTOMATION_BUNDLE_FORMAT,
  parseBundle,
  parseImportRequest,
  type ImportAction,
  type ImportStrategy,
  type ParsedImportItem,
} from './automation-bundle';

interface ImportPlanItem {
  sourceId: string;
  name: string;
  kind: 'new' | 'conflict';
  action: ImportAction;
  existingId?: string;
  existingName?: string;
  warnings: string[];
}

export interface AutomationImportPlan {
  format: string;
  version: number;
  strategy: ImportStrategy;
  items: ImportPlanItem[];
  counts: { add: number; replace: number; copy: number; skip: number };
  warnings: string[];
  requiresConfirmation: true;
}

export interface AutomationImportResult {
  summary: { added: number; replaced: number; copied: number; skipped: number };
  automations: { id: string; sourceId: string; name: string; action: ImportAction }[];
  warnings: string[];
  requiresConfirmation: true;
}

function resolvePlanAction(
  item: ParsedImportItem,
  existing: AutomationDefinition | undefined,
  strategy: ImportStrategy,
  resolutions: Record<string, ImportAction>,
): ImportAction {
  const override = resolutions[item.id];
  if (override !== undefined) {
    if (existing && override === 'add')
      throw new AutomationError(400, 'INVALID_IMPORT_RESOLUTION', '冲突项不支持 add，请选择 skip、replace 或 copy');
    if (!existing && (override === 'replace' || override === 'copy')) {
      throw new AutomationError(400, 'INVALID_IMPORT_RESOLUTION', '新项不支持 replace 或 copy，请选择 add 或 skip');
    }
    return override;
  }
  if (!existing) return 'add';
  if (strategy === 'overwrite') return 'replace';
  if (strategy === 'copy') return 'copy';
  return 'skip';
}

function resolveDetails(store: Store, tenantId: string, item: ParsedImportItem) {
  const providers = store.listProviders().filter((provider) => provider.enabled);
  if (!providers.length) throw new AutomationError(400, 'PROVIDER_UNAVAILABLE', '请先在设置中启用模型供应商');
  const warnings: string[] = [];
  const requested = item.providerId ? providers.find((provider) => provider.id === item.providerId) : providers[0];
  const provider = requested ?? providers[0];
  if (item.providerId && !requested) warnings.push(`模型供应商 ${item.providerId} 当前不可用，导入时将回退到 ${provider.id}`);
  const materials = item.materials.filter((ref) => store.materials.sizeForTenant(ref, tenantId) !== undefined);
  if (materials.length !== item.materials.length) {
    warnings.push(`有 ${item.materials.length - materials.length} 个附件在当前工作区不可用，已跳过`);
  }
  return { providerId: provider.id, model: item.model || provider.model, materials, warnings };
}

function buildPlan(
  store: Store,
  tenantId: string,
  items: ParsedImportItem[],
  existingList: AutomationDefinition[],
  strategy: ImportStrategy,
  resolutions: Record<string, ImportAction>,
): AutomationImportPlan {
  const existingById = new Map(existingList.map((item) => [item.id, item]));
  const planItems: ImportPlanItem[] = items.map((item) => {
    const existing = existingById.get(item.id);
    const action = resolvePlanAction(item, existing, strategy, resolutions);
    const warnings: string[] = [];
    if (action !== 'skip') {
      warnings.push(...resolveDetails(store, tenantId, item).warnings);
      if (!existing && store.automations.getAny(item.id)) {
        warnings.push('该 id 已被其他租户占用，导入时将生成新的自动化 id');
      }
    }
    return {
      sourceId: item.id,
      name: item.name,
      kind: existing ? 'conflict' : 'new',
      action,
      ...(existing ? { existingId: existing.id, existingName: existing.name } : {}),
      warnings,
    };
  });
  const counts = { add: 0, replace: 0, copy: 0, skip: 0 };
  for (const item of planItems) counts[item.action]++;
  return {
    format: AUTOMATION_BUNDLE_FORMAT,
    version: 1,
    strategy,
    items: planItems,
    counts,
    warnings: ['导入后的自动化一律进入草稿/待确认状态，不会自动启用，需要逐项手动确认后才会运行'],
    requiresConfirmation: true,
  };
}

export function previewAutomationImport(
  store: Store,
  _workspace: (tenantId: string) => string,
  tenantId: string,
  bundleInput: unknown,
  _now: number,
): AutomationImportPlan {
  const request = parseImportRequest(bundleInput);
  const parsed = parseBundle(request.bundle);
  return buildPlan(store, tenantId, parsed.items, store.automations.list(tenantId), request.strategy, request.resolutions);
}

function replaceDefinition(
  existing: AutomationDefinition,
  item: ParsedImportItem,
  details: ReturnType<typeof resolveDetails>,
  now: number,
): AutomationDefinition {
  return {
    ...existing,
    name: item.name,
    prompt: item.prompt,
    trigger: item.trigger,
    deliveryPolicy: item.deliveryPolicy,
    retryPolicy: item.retryPolicy,
    misfireGraceMs: item.misfireGraceMs,
    overlapPolicy: item.overlapPolicy,
    providerId: details.providerId,
    model: details.model,
    budgetUsd: item.budgetUsd,
    budgetPolicy: item.budgetPolicy,
    materials: details.materials,
    state: 'draft',
    approval: 'pending',
    nextDueAt: undefined,
    lastTriggeredAt: undefined,
    triggerValue: undefined,
    triggerEtag: undefined,
    triggerLastModified: undefined,
    triggerCheckedAt: undefined,
    triggerError: undefined,
    revision: existing.revision + 1,
    updatedAt: now,
  };
}

function createDefinition(
  store: Store,
  workspace: (tenantId: string) => string,
  tenantId: string,
  item: ParsedImportItem,
  details: ReturnType<typeof resolveDetails>,
  action: ImportAction,
  now: number,
): AutomationDefinition {
  const id = action === 'copy' || store.automations.getAny(item.id) ? randomUUID() : item.id;
  return {
    id,
    tenantId,
    workspace: workspace(tenantId),
    name: item.name,
    prompt: item.prompt,
    trigger: item.trigger,
    state: 'draft',
    approval: 'pending',
    createdBy: 'user',
    providerId: details.providerId,
    model: details.model,
    budgetUsd: item.budgetUsd,
    budgetPolicy: item.budgetPolicy,
    deliveryPolicy: item.deliveryPolicy,
    retryPolicy: item.retryPolicy,
    misfireGraceMs: item.misfireGraceMs,
    overlapPolicy: item.overlapPolicy,
    materials: details.materials,
    nextDueAt: undefined,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function newAutomationDefinition(
  store: Store,
  workspace: (tenantId: string) => string,
  tenantId: string,
  item: ParsedImportItem,
  existing: AutomationDefinition | undefined,
  action: ImportAction,
  now: number,
): AutomationDefinition {
  const details = resolveDetails(store, tenantId, item);
  if (action === 'replace' && existing) return replaceDefinition(existing, item, details, now);
  return createDefinition(store, workspace, tenantId, item, details, action, now);
}

function applyPlannedItem(
  store: Store,
  workspace: (tenantId: string) => string,
  tenantId: string,
  item: ParsedImportItem,
  planned: ImportPlanItem,
  existingById: Map<string, AutomationDefinition>,
  now: number,
): { id: string; sourceId: string; name: string; action: ImportAction } {
  if (planned.action === 'skip') return { id: planned.existingId ?? item.id, sourceId: item.id, name: item.name, action: 'skip' };
  const existing = existingById.get(item.id);
  const definition = newAutomationDefinition(store, workspace, tenantId, item, existing, planned.action, now);
  if (planned.action === 'replace' && existing) {
    store.automations.update(definition, existing.revision);
  } else {
    store.automations.create(definition);
  }
  existingById.set(definition.id, definition);
  return { id: definition.id, sourceId: item.id, name: item.name, action: planned.action };
}

export function applyAutomationImport(
  store: Store,
  workspace: (tenantId: string) => string,
  tenantId: string,
  bundleInput: unknown,
  now: number,
): AutomationImportResult {
  return store.automations.transaction(() => {
    const request = parseImportRequest(bundleInput);
    const parsed = parseBundle(request.bundle);
    const existingList = store.automations.list(tenantId);
    const plan = buildPlan(store, tenantId, parsed.items, existingList, request.strategy, request.resolutions);
    if (plan.items.some((item) => item.action !== 'skip')) {
      const providers = store.listProviders().filter((provider) => provider.enabled);
      if (!providers.length) throw new AutomationError(400, 'PROVIDER_UNAVAILABLE', '请先在设置中启用模型供应商');
    }
    const existingById = new Map(existingList.map((item) => [item.id, item]));
    const applied = parsed.items.map((item, index) =>
      applyPlannedItem(store, workspace, tenantId, item, plan.items[index], existingById, now),
    );
    const summary = { added: 0, replaced: 0, copied: 0, skipped: 0 };
    for (const result of applied) {
      if (result.action === 'add') summary.added++;
      else if (result.action === 'replace') summary.replaced++;
      else if (result.action === 'copy') summary.copied++;
      else summary.skipped++;
    }
    const warnings = [...plan.warnings, ...plan.items.flatMap((item) => item.warnings)];
    return { summary, automations: applied, warnings, requiresConfirmation: true as const };
  });
}
