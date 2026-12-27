import { createHash } from 'node:crypto';
import type { MaterialRef } from '../kernel/material';
import type { Store } from './db';
import type { AutomationDefinition, AutomationTrigger } from './automations';
import { AutomationError } from './automation-errors';
import { normalizeDeliveryPolicy } from './automation-delivery/types';
import {
  DEFAULT_MISFIRE_GRACE_MS,
  DEFAULT_RETRY_POLICY,
  normalizeMisfireGraceMs,
  normalizeRetryPolicy,
  type AutomationRetryPolicy,
} from './automation-resilience';
import { assertValidTrigger } from './automation-trigger';

export const AUTOMATION_BUNDLE_FORMAT = 'maharness.automation.bundle';
const BUNDLE_VERSION = 1;
const MAX_BUNDLE_ITEMS = 200;
const MAX_ID_LENGTH = 128;
const IMPORT_ACTIONS = new Set(['add', 'skip', 'replace', 'copy']);

export type ImportStrategy = 'skip' | 'overwrite' | 'copy';
export type ImportAction = 'add' | 'skip' | 'replace' | 'copy';

export interface ParsedImportItem {
  id: string;
  name: string;
  prompt: string;
  trigger: AutomationTrigger;
  deliveryPolicy: string;
  retryPolicy: AutomationRetryPolicy;
  misfireGraceMs: number;
  overlapPolicy: 'skip' | 'queue';
  providerId?: string;
  model?: string;
  budgetUsd?: number;
  budgetPolicy?: 'advisory' | 'enforce';
  materials: MaterialRef[];
}

export interface ImportRequest {
  bundle: unknown;
  strategy: ImportStrategy;
  resolutions: Record<string, ImportAction>;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, canonical(record[key])]),
    );
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function bundlePayload(exportedAt: number, automations: unknown[]): Record<string, unknown> {
  return { format: AUTOMATION_BUNDLE_FORMAT, version: BUNDLE_VERSION, exportedAt, automations };
}

function exportItem(item: AutomationDefinition): Record<string, unknown> {
  return {
    id: item.id,
    name: item.name,
    prompt: item.prompt,
    trigger: item.trigger,
    deliveryPolicy: item.deliveryPolicy ?? normalizeDeliveryPolicy(undefined),
    retryPolicy: item.retryPolicy,
    misfireGraceMs: item.misfireGraceMs,
    overlapPolicy: item.overlapPolicy,
    ...(item.providerId ? { providerId: item.providerId } : {}),
    ...(item.model ? { model: item.model } : {}),
    ...(item.budgetUsd !== undefined ? { budgetUsd: item.budgetUsd } : {}),
    ...(item.budgetPolicy ? { budgetPolicy: item.budgetPolicy } : {}),
    materials: item.materials,
  };
}

export function exportAutomationBundle(
  store: Store,
  tenantId: string,
  ids: string[] | undefined,
  now: number,
): { format: 'json'; contentType: string; filename: string; content: string } {
  const items = ids
    ? ids.map((id) => {
        const item = store.automations.get(tenantId, id);
        if (!item) throw new AutomationError(404, 'AUTOMATION_NOT_FOUND', `自动化 ${id} 不存在`);
        return item;
      })
    : store.automations.list(tenantId);
  const automations = items.map(exportItem);
  const payload = bundlePayload(now, automations);
  const bundle = { ...payload, integrity: { algorithm: 'sha256', digest: sha256(canonicalJson(payload)) } };
  const date = new Date(now).toISOString().slice(0, 10);
  return {
    format: 'json',
    contentType: 'application/json; charset=utf-8',
    filename: `maharness-automations-${date}.json`,
    content: `${JSON.stringify(bundle, null, 2)}\n`,
  };
}

function parseResolutions(value: unknown): Record<string, ImportAction> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AutomationError(400, 'INVALID_IMPORT_RESOLUTION', '逐项决策必须是对象');
  }
  const resolutions: Record<string, ImportAction> = {};
  for (const [key, action] of Object.entries(value as Record<string, unknown>)) {
    if (typeof action !== 'string' || !IMPORT_ACTIONS.has(action)) {
      throw new AutomationError(400, 'INVALID_IMPORT_RESOLUTION', '逐项决策仅支持 add、skip、replace 或 copy');
    }
    resolutions[key] = action as ImportAction;
  }
  return resolutions;
}

export function parseImportRequest(input: unknown): ImportRequest {
  const wrapper = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const bundle = Object.hasOwn(wrapper, 'bundle') ? wrapper.bundle : input;
  const strategy = wrapper.strategy === undefined ? 'skip' : wrapper.strategy;
  if (strategy !== 'skip' && strategy !== 'overwrite' && strategy !== 'copy') {
    throw new AutomationError(400, 'INVALID_IMPORT_STRATEGY', '导入策略仅支持 skip、overwrite 或 copy');
  }
  return { bundle, strategy, resolutions: parseResolutions(wrapper.resolutions) };
}

function invalidBundle(message: string): AutomationError {
  return new AutomationError(400, 'INVALID_AUTOMATION_BUNDLE', message);
}

function hasWhitespaceOrControl(value: string): boolean {
  if (/\s/.test(value)) return true;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseIdentity(raw: Record<string, unknown>, label: string): { id: string; name: string; prompt: string } {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || id.length > MAX_ID_LENGTH || hasWhitespaceOrControl(id)) throw invalidBundle(`${label}的 id 无效`);
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 120) throw invalidBundle(`${label}的名称需为 1-120 字`);
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  if (!prompt || prompt.length > 20_000) throw invalidBundle(`${label}的任务提示需为 1-20000 字`);
  return { id, name, prompt };
}

function parseBudget(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const budget = Number(value);
  if (!Number.isFinite(budget) || budget < 0) throw invalidBundle(`${label}的预算必须是非负数`);
  return budget;
}

function parseMaterials(value: unknown, label: string): MaterialRef[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > 10 ||
    value.some((ref) => !ref || typeof ref.id !== 'string' || typeof ref.version !== 'string')
  ) {
    throw invalidBundle(`${label}的附件引用无效`);
  }
  return value.map((ref) => ({ id: String(ref.id), version: String(ref.version) }));
}

function parsePolicies(raw: Record<string, unknown>, label: string) {
  const retry = normalizeRetryPolicy(raw.retryPolicy, DEFAULT_RETRY_POLICY);
  if (!retry.ok) throw invalidBundle(`${label}的重试策略无效：${retry.message}`);
  const grace = normalizeMisfireGraceMs(raw.misfireGraceMs, DEFAULT_MISFIRE_GRACE_MS);
  if (!grace.ok) throw invalidBundle(`${label}的补跑宽限无效：${grace.message}`);
  if (raw.overlapPolicy !== undefined && raw.overlapPolicy !== 'skip' && raw.overlapPolicy !== 'queue') {
    throw invalidBundle(`${label}的并发策略无效`);
  }
  if (raw.budgetPolicy !== undefined && raw.budgetPolicy !== 'advisory' && raw.budgetPolicy !== 'enforce') {
    throw invalidBundle(`${label}的预算策略无效`);
  }
  return {
    trigger: assertValidTrigger(raw.trigger),
    deliveryPolicy: normalizeDeliveryPolicy(raw.deliveryPolicy),
    retryPolicy: retry.value,
    misfireGraceMs: grace.value,
    overlapPolicy: raw.overlapPolicy === 'queue' ? ('queue' as const) : ('skip' as const),
    budgetUsd: parseBudget(raw.budgetUsd, label),
    ...(raw.budgetPolicy ? { budgetPolicy: raw.budgetPolicy as 'advisory' | 'enforce' } : {}),
  };
}

function parseBundleItem(value: unknown, index: number): ParsedImportItem {
  const label = `第 ${index + 1} 个自动化`;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidBundle(`${label}格式无效`);
  const raw = value as Record<string, unknown>;
  const identity = parseIdentity(raw, label);
  const providerId = typeof raw.providerId === 'string' && raw.providerId.trim() ? raw.providerId.trim() : undefined;
  const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : undefined;
  return {
    ...identity,
    ...parsePolicies(raw, label),
    ...(providerId ? { providerId } : {}),
    ...(model ? { model } : {}),
    materials: parseMaterials(raw.materials, label),
  };
}

function requireBundleRecord(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidBundle('导入包必须是 JSON 对象');
  return input as Record<string, unknown>;
}

function requireExportedAt(raw: Record<string, unknown>): number {
  const exportedAt = typeof raw.exportedAt === 'number' && Number.isFinite(raw.exportedAt) ? raw.exportedAt : Number.NaN;
  if (!Number.isFinite(exportedAt) || exportedAt <= 0) throw invalidBundle('导入包缺少有效的 exportedAt');
  return exportedAt;
}

function verifyBundleIntegrity(raw: Record<string, unknown>, exportedAt: number, automations: unknown[]): void {
  const integrity = raw.integrity as { algorithm?: unknown; digest?: unknown } | undefined;
  if (!integrity || integrity.algorithm !== 'sha256' || typeof integrity.digest !== 'string' || !/^[a-f0-9]{64}$/.test(integrity.digest)) {
    throw new AutomationError(400, 'AUTOMATION_IMPORT_INTEGRITY', '导入包缺少有效的 sha256 完整性信息');
  }
  const expected = sha256(canonicalJson(bundlePayload(exportedAt, automations)));
  if (expected !== integrity.digest) {
    throw new AutomationError(400, 'AUTOMATION_IMPORT_INTEGRITY', '导入包完整性校验失败，内容可能被修改');
  }
}

function assertUniqueIds(items: ParsedImportItem[]): void {
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) throw new AutomationError(400, 'AUTOMATION_IMPORT_BUNDLE_DUPLICATE_ID', `导入包内自动化 id 重复：${item.id}`);
    ids.add(item.id);
  }
}

export function parseBundle(input: unknown): { exportedAt: number; items: ParsedImportItem[] } {
  const raw = requireBundleRecord(input);
  if (raw.format !== AUTOMATION_BUNDLE_FORMAT) {
    throw new AutomationError(400, 'AUTOMATION_IMPORT_UNSUPPORTED_FORMAT', '仅支持 maharness.automation.bundle 格式');
  }
  if (raw.version !== BUNDLE_VERSION) {
    throw new AutomationError(400, 'AUTOMATION_IMPORT_UNSUPPORTED_VERSION', `仅支持版本 ${BUNDLE_VERSION} 的自动化导入包`);
  }
  const exportedAt = requireExportedAt(raw);
  if (!Array.isArray(raw.automations)) throw invalidBundle('导入包缺少 automations 数组');
  if (raw.automations.length > MAX_BUNDLE_ITEMS) throw invalidBundle(`单个导入包最多包含 ${MAX_BUNDLE_ITEMS} 个自动化`);
  verifyBundleIntegrity(raw, exportedAt, raw.automations);
  const items = raw.automations.map(parseBundleItem);
  assertUniqueIds(items);
  return { exportedAt, items };
}
