import { memoryAdminHelpers as h } from './admin-helpers';
import type { MemoryBlockView, MemoryFactView } from './admin-types';
import { normalizeMemoryText } from './io-format';
import type { MemoryExportBlock, MemoryExportFact, MemoryImportAction, MemoryImportStrategy, ParsedMemoryBundle } from './io-types';
import type { MemoryFact } from './schema';
import { MAX_BLOCKS_PER_TENANT, MAX_FACTS_PER_TENANT, type MemoryRuntime } from './runtime';

const { fail, viewFact } = h;

export type MemoryImportItemKind =
  | 'new'
  | 'identical'
  | 'duplicate_text'
  | 'id_conflict'
  | 'new_conflict'
  | 'block_new'
  | 'block_identical'
  | 'block_conflict';

export interface MemoryImportItem {
  type: 'fact' | 'block';
  key: string;
  kind: MemoryImportItemKind;
  incoming: MemoryExportFact | MemoryExportBlock;
  existing?: MemoryFactView | MemoryBlockView;
  action: MemoryImportAction;
  allowedActions: MemoryImportAction[];
  reason?: string;
}

export interface MemoryImportCounts {
  factsTotal: number;
  blocksTotal: number;
  add: number;
  replace: number;
  merge: number;
  copy: number;
  skip: number;
  conflicts: number;
}

export interface MemoryImportQuota {
  factsBefore: number;
  factsAfter: number;
  factLimit: number;
  blocksBefore: number;
  blocksAfter: number;
  blockLimit: number;
  exceeded: boolean;
}

export interface MemoryImportPlan {
  format: string;
  version: number;
  exportedAt: number;
  warnings: string[];
  strategy: MemoryImportStrategy;
  items: MemoryImportItem[];
  counts: MemoryImportCounts;
  quota: MemoryImportQuota;
}

export interface MemoryImportSummary {
  format: string;
  added: number;
  replaced: number;
  merged: number;
  skipped: number;
  blocksAdded: number;
  blocksReplaced: number;
}

export interface MemoryImportOptions {
  strategy?: unknown;
  resolutions?: unknown;
}

const STRATEGIES: MemoryImportStrategy[] = ['merge', 'overwrite', 'skip'];

function parseStrategy(value: unknown): MemoryImportStrategy {
  if (value === undefined || value === null || value === '') return 'merge';
  if (typeof value !== 'string' || !STRATEGIES.includes(value as MemoryImportStrategy)) {
    throw fail(400, 'MEMORY_IMPORT_INVALID_STRATEGY', '导入策略无效：可选 merge、overwrite 或 skip');
  }
  return value as MemoryImportStrategy;
}

function parseResolutions(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw fail(400, 'MEMORY_IMPORT_INVALID_RESOLUTION', '逐项导入决策格式无效');
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 400) throw fail(400, 'MEMORY_IMPORT_INVALID_RESOLUTION', '逐项导入决策数量过多');
  return Object.fromEntries(entries);
}

function allowedFactActions(kind: MemoryImportItemKind): MemoryImportAction[] {
  if (kind === 'identical') return ['skip'];
  if (kind === 'duplicate_text') return ['merge_into_existing', 'replace', 'skip'];
  if (kind === 'id_conflict') return ['add_as_copy', 'replace', 'skip'];
  return ['add', 'skip'];
}

function defaultFactAction(kind: MemoryImportItemKind, strategy: MemoryImportStrategy): MemoryImportAction {
  if (kind === 'identical') return 'skip';
  if (kind === 'duplicate_text') return strategy === 'merge' ? 'merge_into_existing' : strategy === 'overwrite' ? 'replace' : 'skip';
  if (kind === 'id_conflict') return strategy === 'merge' ? 'add_as_copy' : strategy === 'overwrite' ? 'replace' : 'skip';
  return 'add';
}

function defaultBlockAction(kind: MemoryImportItemKind, strategy: MemoryImportStrategy): MemoryImportAction {
  if (kind === 'block_identical') return 'skip';
  if (kind === 'block_conflict') return strategy === 'overwrite' ? 'replace' : 'skip';
  return 'add';
}

function sameStringSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

function sameFact(existing: MemoryFact, incoming: MemoryExportFact): boolean {
  return (
    existing.text === incoming.text &&
    existing.ts === incoming.ts &&
    existing.source === incoming.source &&
    existing.confidence === incoming.confidence &&
    existing.expiresAt === incoming.expiresAt &&
    existing.revokedAt === incoming.revokedAt &&
    existing.pinned === incoming.pinned &&
    sameStringSet(existing.conflictsWith, incoming.conflictsWith)
  );
}

function conflictReason(kind: MemoryImportItemKind, existing?: MemoryFactView | MemoryBlockView): string | undefined {
  if (kind === 'duplicate_text') return '已有不同 ID 的相同内容记忆，可合并、覆盖或跳过';
  if (kind === 'id_conflict') return 'ID 相同但内容不同，可另存副本、覆盖或跳过';
  if (kind === 'new_conflict') return '导入后会与现有记忆建立冲突引用，可在冲突面板中解决';
  if (kind === 'block_conflict') return `核心块「${(existing as MemoryBlockView | undefined)?.name ?? ''}」已存在且内容不同`;
  return undefined;
}

function sanitizeReason(kind: MemoryImportItemKind, existing?: MemoryFactView | MemoryBlockView): string | undefined {
  return conflictReason(kind, existing);
}

function resolveItemAction(
  key: string,
  allowed: MemoryImportAction[],
  fallback: MemoryImportAction,
  resolutions: Record<string, unknown>,
): MemoryImportAction {
  if (!(key in resolutions)) return fallback;
  const chosen = resolutions[key];
  if (typeof chosen !== 'string' || !allowed.includes(chosen as MemoryImportAction)) {
    throw fail(400, 'MEMORY_IMPORT_INVALID_RESOLUTION', `导入项「${key}」不支持该处理方式：${String(chosen)}`);
  }
  return chosen as MemoryImportAction;
}

function buildFactItems(
  incoming: MemoryExportFact[],
  existing: MemoryFact[],
  strategy: MemoryImportStrategy,
  resolutions: Record<string, unknown>,
  now: number,
): MemoryImportItem[] {
  const byId = new Map(existing.map((fact) => [fact.id, fact]));
  const byText = new Map<string, MemoryFact>();
  for (const fact of [...existing].sort((a, b) => b.ts - a.ts || a.id.localeCompare(b.id))) {
    const text = normalizeMemoryText(fact.text);
    if (!byText.has(text)) byText.set(text, fact);
  }
  const items: MemoryImportItem[] = [];
  for (const fact of incoming) {
    const existingSameId = byId.get(fact.id);
    const duplicate = existingSameId ? undefined : byText.get(normalizeMemoryText(fact.text));
    let kind: MemoryImportItemKind = 'new';
    let existingForItem: MemoryFact | undefined;
    if (existingSameId) {
      kind = sameFact(existingSameId, fact) ? 'identical' : 'id_conflict';
      existingForItem = existingSameId;
    } else if (duplicate) {
      kind = 'duplicate_text';
      existingForItem = duplicate;
    } else if (fact.conflictsWith.some((id) => id !== fact.id && byId.get(id)?.revokedAt === undefined && byId.has(id))) {
      kind = 'new_conflict';
    }
    const allowed = allowedFactActions(kind);
    const action = resolveItemAction(fact.id, allowed, defaultFactAction(kind, strategy), resolutions);
    const existingView = existingForItem ? viewFact(existingForItem, now) : undefined;
    items.push({
      type: 'fact',
      key: fact.id,
      kind,
      incoming: { ...fact, conflictsWith: [...fact.conflictsWith] },
      ...(existingView ? { existing: existingView } : {}),
      action,
      allowedActions: allowed,
      ...(existingView ? { reason: sanitizeReason(kind, existingView) } : { reason: sanitizeReason(kind) }),
    });
  }
  return items;
}

function buildBlockItems(
  runtime: MemoryRuntime,
  tenantId: string,
  blocks: MemoryExportBlock[],
  strategy: MemoryImportStrategy,
  resolutions: Record<string, unknown>,
): MemoryImportItem[] {
  const prefix = `${tenantId}\0`;
  const items: MemoryImportItem[] = [];
  for (const block of blocks) {
    const key = `block:${block.name}`;
    const existing = runtime.blocks[`${prefix}${block.name}`];
    let kind: MemoryImportItemKind = 'block_new';
    if (existing) kind = existing.content === block.content ? 'block_identical' : 'block_conflict';
    const allowed: MemoryImportAction[] =
      kind === 'block_identical' ? ['skip'] : kind === 'block_new' ? ['add', 'skip'] : ['skip', 'replace'];
    const action = resolveItemAction(key, allowed, defaultBlockAction(kind, strategy), resolutions);
    const existingView: MemoryBlockView | undefined = existing
      ? { name: block.name, content: existing.content, ts: existing.ts }
      : undefined;
    items.push({
      type: 'block',
      key,
      kind,
      incoming: { ...block },
      ...(existingView ? { existing: existingView } : {}),
      action,
      allowedActions: allowed,
      ...(existingView ? { reason: sanitizeReason(kind, existingView) } : {}),
    });
  }
  return items;
}

function countItems(items: MemoryImportItem[], factsTotal: number, blocksTotal: number): MemoryImportCounts {
  const counts: MemoryImportCounts = { factsTotal, blocksTotal, add: 0, replace: 0, merge: 0, copy: 0, skip: 0, conflicts: 0 };
  for (const item of items) {
    if (item.action === 'add') counts.add += 1;
    else if (item.action === 'replace') counts.replace += 1;
    else if (item.action === 'merge_into_existing') counts.merge += 1;
    else if (item.action === 'add_as_copy') counts.copy += 1;
    else counts.skip += 1;
    if (['duplicate_text', 'id_conflict', 'new_conflict', 'block_conflict'].includes(item.kind)) counts.conflicts += 1;
  }
  return counts;
}

function quotaOf(
  factItems: MemoryImportItem[],
  blockItems: MemoryImportItem[],
  factsBefore: number,
  blocksBefore: number,
): MemoryImportQuota {
  const factsAdded = factItems.filter((item) => item.action === 'add' || item.action === 'add_as_copy').length;
  const blocksAdded = blockItems.filter((item) => item.action === 'add').length;
  const factsAfter = factsBefore + factsAdded;
  const blocksAfter = blocksBefore + blocksAdded;
  return {
    factsBefore,
    factsAfter,
    factLimit: MAX_FACTS_PER_TENANT,
    blocksBefore,
    blocksAfter,
    blockLimit: MAX_BLOCKS_PER_TENANT,
    exceeded: factsAfter > MAX_FACTS_PER_TENANT || blocksAfter > MAX_BLOCKS_PER_TENANT,
  };
}

export function buildImportPlan(
  runtime: MemoryRuntime,
  tenantId: string,
  parsed: ParsedMemoryBundle,
  options: MemoryImportOptions,
  now: number,
): MemoryImportPlan {
  const strategy = parseStrategy(options.strategy);
  const resolutions = parseResolutions(options.resolutions);
  const existingFacts = runtime.facts.filter((fact) => fact.tenantId === tenantId);
  const prefix = `${tenantId}\0`;
  const existingBlocks = Object.keys(runtime.blocks).filter((key) => key.startsWith(prefix)).length;
  const factItems = buildFactItems(parsed.facts, existingFacts, strategy, resolutions, now);
  const blockItems = buildBlockItems(runtime, tenantId, parsed.blocks, strategy, resolutions);
  const items = [...factItems, ...blockItems];
  return {
    format: parsed.format,
    version: parsed.version,
    exportedAt: parsed.exportedAt,
    warnings: [...parsed.warnings],
    strategy,
    items,
    counts: countItems(items, parsed.facts.length, parsed.blocks.length),
    quota: quotaOf(factItems, blockItems, existingFacts.length, existingBlocks),
  };
}
