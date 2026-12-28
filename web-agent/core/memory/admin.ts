import { randomUUID } from 'node:crypto';
import type {
  MemoryBlockView,
  MemoryCleanupMode,
  MemoryFactCreateInput,
  MemoryFactPatch,
  MemoryFactView,
  MemoryListQuery,
  MemoryListResult,
  MemoryStats,
} from './admin-types';
import { memoryAdminHelpers as h } from './admin-helpers';
const {
  applyPatchFields,
  blockViewList,
  buildStats,
  compareFactViews,
  emptyTenantGuard,
  fail,
  linkConflicts,
  matchesFilter,
  memoryFactStatus,
  normalizeListQuery,
  parseBlockFields,
  parseBlockNameField,
  parseFactCreate,
  parsePatch,
  validateConflicts,
  viewFact,
} = h;
import { buildFact, type MemoryFact } from './schema';
import { MemoryGovernanceService } from './governance';
import type { MemoryLlmComplete } from './llm-extract';
import { detectSemanticConflicts } from './semantic-conflicts';
import {
  applyConflictResolution,
  listMemoryConflicts,
  parseConflictResolveInput,
  type ConflictResolveResult,
  type MemoryConflictList,
} from './conflicts';
import { exportMemoryBundle, parseMemoryImport, renderMemoryMarkdown } from './io-format';
import { applyMemoryImport } from './io-apply';
import { buildImportPlan, type MemoryImportOptions, type MemoryImportPlan, type MemoryImportSummary } from './io-plan';
import { MAX_BLOCKS_PER_TENANT, MAX_FACTS_PER_TENANT, type MemoryBlock, type MemoryRuntime } from './runtime';

/** 面向用户管理面的长期记忆服务；Agent 工具继续复用同一 runtime，读写同一份持久状态。 */
export class MemoryAdminService {
  readonly governance: MemoryGovernanceService;

  constructor(
    private readonly runtime: MemoryRuntime,
    private readonly now: () => number = Date.now,
    llm?: MemoryLlmComplete,
  ) {
    this.governance = new MemoryGovernanceService(runtime, now, llm);
  }

  list(tenantIdInput: string, query: MemoryListQuery = {}): MemoryListResult {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const now = this.now();
    const { filter, needle, offset, limit } = normalizeListQuery(query);
    const all = this.tenantViews(tenantId, now);
    const filtered = all
      .filter((fact) => matchesFilter(fact, filter) && (!needle || fact.text.toLowerCase().includes(needle)))
      .sort(compareFactViews);
    return {
      facts: filtered.slice(offset, limit === undefined ? undefined : offset + limit),
      total: filtered.length,
      stats: buildStats(all, this.blockCount(tenantId)),
    };
  }

  stats(tenantIdInput: string): MemoryStats {
    const tenantId = emptyTenantGuard(tenantIdInput);
    return buildStats(this.tenantViews(tenantId, this.now()), this.blockCount(tenantId));
  }

  async create(tenantIdInput: string, input: MemoryFactCreateInput): Promise<MemoryFactView> {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const parsed = parseFactCreate(input, this.now());
    const vector = await this.tryEmbed(tenantId, parsed.text);
    return this.runtime.transaction(() => {
      this.assertFactQuota(tenantId);
      const now = this.now();
      const semantic = detectSemanticConflicts(
        parsed.text,
        vector,
        this.runtime.facts.filter((fact) => fact.tenantId === tenantId),
        this.runtime.vectors,
        this.runtime.policy.conflictThreshold,
        now,
      ).map((conflict) => conflict.factId);
      const requested = [...new Set([...parsed.conflictsWith, ...semantic])];
      const conflictsWith = validateConflicts(this.runtime, tenantId, requested);
      const fact = buildFact(randomUUID(), parsed.text, now, {
        source: parsed.source,
        confidence: parsed.confidence,
        ...(parsed.expiresAt === null || parsed.expiresAt === undefined ? {} : { expiresAt: parsed.expiresAt }),
        pinned: parsed.pinned,
        conflictsWith: [],
        tenantId,
      });
      linkConflicts(this.runtime, tenantId, fact, conflictsWith);
      this.runtime.facts.push(fact);
      if (vector) this.runtime.vectors[fact.id] = vector;
      return viewFact(fact, this.now());
    });
  }

  async update(tenantIdInput: string, id: string, patch: MemoryFactPatch): Promise<MemoryFactView> {
    const tenantId = emptyTenantGuard(tenantIdInput);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw fail(400, 'MEMORY_INVALID_PATCH', '修改内容格式无效');
    const now = this.now();
    const next = parsePatch(patch, now);
    if (!next.hasChange) return viewFact(this.requireFact(tenantId, id), now);
    if (next.text !== undefined) next.vector = await this.tryEmbed(tenantId, next.text);
    return this.runtime.transaction(() => {
      const fact = this.requireFact(tenantId, id);
      const conflicts = next.conflictsWith ? validateConflicts(this.runtime, tenantId, next.conflictsWith, fact.id) : undefined;
      applyPatchFields(this.runtime, fact, next, conflicts, this.now());
      if (next.text !== undefined && next.vector) this.runtime.vectors[fact.id] = next.vector;
      return viewFact(fact, this.now());
    });
  }

  revoke(tenantIdInput: string, id: string): MemoryFactView {
    const tenantId = emptyTenantGuard(tenantIdInput);
    return this.runtime.transaction(() => {
      const fact = this.requireFact(tenantId, id);
      if (fact.revokedAt === undefined) fact.revokedAt = this.now();
      return viewFact(fact, this.now());
    });
  }

  restore(tenantIdInput: string, id: string): MemoryFactView {
    const tenantId = emptyTenantGuard(tenantIdInput);
    return this.runtime.transaction(() => {
      const fact = this.requireFact(tenantId, id);
      if (fact.revokedAt !== undefined) delete fact.revokedAt;
      return viewFact(fact, this.now());
    });
  }

  remove(tenantIdInput: string, id: string): { removed: string; count: number } {
    const tenantId = emptyTenantGuard(tenantIdInput);
    return this.runtime.transaction(() => {
      const fact = this.requireFact(tenantId, id);
      this.removeFacts([fact]);
      return { removed: id, count: this.runtime.facts.filter((item) => item.tenantId === tenantId).length };
    });
  }

  cleanup(tenantIdInput: string, options: MemoryCleanupMode = {}): { removed: number; ids: string[] } {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const mode = options.mode ?? 'both';
    if (mode !== 'expired' && mode !== 'revoked' && mode !== 'both') throw fail(400, 'MEMORY_INVALID_CLEANUP', '清理模式无效');
    return this.runtime.transaction(() => {
      const now = this.now();
      const targets = this.runtime.facts.filter((fact) => {
        if (fact.tenantId !== tenantId) return false;
        const status = memoryFactStatus(fact, now);
        return (mode === 'both' && status !== 'active') || status === mode;
      });
      this.removeFacts(targets);
      return { removed: targets.length, ids: targets.map((fact) => fact.id) };
    });
  }

  listBlocks(tenantIdInput: string): MemoryBlockView[] {
    return blockViewList(this.runtime, emptyTenantGuard(tenantIdInput));
  }

  setBlock(tenantIdInput: string, nameInput: unknown, contentInput: unknown): MemoryBlockView {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const { name, content } = parseBlockFields(nameInput, contentInput);
    const key = this.runtime.blockKey(tenantId, name);
    return this.runtime.transaction(() => {
      if (!(key in this.runtime.blocks) && this.blockCount(tenantId) >= MAX_BLOCKS_PER_TENANT)
        throw fail(409, 'MEMORY_BLOCK_LIMIT', `核心记忆块已达上限（${MAX_BLOCKS_PER_TENANT} 个），请先删除过时块`);
      const block: MemoryBlock = { content, ts: this.now() };
      this.runtime.blocks[key] = block;
      return { name, content: block.content, ts: block.ts };
    });
  }

  deleteBlock(tenantIdInput: string, nameInput: unknown): { removed: string; blockCount: number } {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const name = parseBlockNameField(nameInput);
    const key = this.runtime.blockKey(tenantId, name);
    return this.runtime.transaction(() => {
      if (!(key in this.runtime.blocks)) throw fail(404, 'MEMORY_BLOCK_NOT_FOUND', `记忆块不存在: ${name}`);
      delete this.runtime.blocks[key];
      return { removed: name, blockCount: this.blockCount(tenantId) };
    });
  }

  exportMemory(
    tenantIdInput: string,
    formatInput: unknown = 'json',
  ): { format: 'json' | 'markdown'; contentType: string; filename: string; content: string } {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const format = formatInput === undefined || formatInput === null || formatInput === '' ? 'json' : formatInput;
    if (format !== 'json' && format !== 'markdown' && format !== 'md') {
      throw fail(400, 'MEMORY_INVALID_EXPORT_FORMAT', '导出格式无效：可选 json 或 markdown');
    }
    const now = this.now();
    const bundle = exportMemoryBundle(this.runtime, tenantId, now);
    const isMarkdown = format === 'markdown' || format === 'md';
    const stamp = new Date(now).toISOString().slice(0, 10);
    return {
      format: isMarkdown ? 'markdown' : 'json',
      contentType: isMarkdown ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8',
      filename: `maharness-memory-${stamp}.${isMarkdown ? 'md' : 'json'}`,
      content: isMarkdown ? renderMemoryMarkdown(bundle) : `${JSON.stringify(bundle, null, 2)}\n`,
    };
  }

  previewImport(tenantIdInput: string, bundleInput: unknown, options: MemoryImportOptions = {}): MemoryImportPlan {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const now = this.now();
    const parsed = parseMemoryImport(bundleInput, now);
    return buildImportPlan(this.runtime, tenantId, parsed, options ?? {}, now);
  }

  async importMemory(
    tenantIdInput: string,
    bundleInput: unknown,
    options: MemoryImportOptions = {},
  ): Promise<{ summary: MemoryImportSummary; warnings: string[]; stats: MemoryStats }> {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const parsed = parseMemoryImport(bundleInput, this.now());
    const preliminary = buildImportPlan(this.runtime, tenantId, parsed, options ?? {}, this.now());
    const vectors = preliminary.quota.exceeded ? new Map<string, number[]>() : await this.embedImportTexts(preliminary, tenantId);
    return this.runtime.transaction(() => {
      const now = this.now();
      const plan = buildImportPlan(this.runtime, tenantId, parsed, options ?? {}, now);
      const summary = applyMemoryImport(this.runtime, tenantId, plan, (text) => vectors.get(text), now);
      return { summary, warnings: [...parsed.warnings], stats: this.stats(tenantId) };
    });
  }

  listConflicts(tenantIdInput: string): MemoryConflictList {
    const tenantId = emptyTenantGuard(tenantIdInput);
    return listMemoryConflicts(this.runtime, tenantId, this.now());
  }

  async resolveConflict(tenantIdInput: string, input: unknown): Promise<ConflictResolveResult & { stats: MemoryStats }> {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const parsed = parseConflictResolveInput(input);
    const vector = parsed.action === 'merge' && parsed.text ? await this.tryEmbed(tenantId, parsed.text) : undefined;
    const result = this.runtime.transaction(() => applyConflictResolution(this.runtime, tenantId, parsed, vector, this.now()));
    return { ...result, stats: this.stats(tenantId) };
  }

  private async embedImportTexts(plan: MemoryImportPlan, tenantId: string): Promise<Map<string, number[]>> {
    const texts: string[] = [];
    for (const item of plan.items) {
      if (item.type !== 'fact') continue;
      const fact = item.incoming as { text: string };
      const needs = item.action === 'add' || item.action === 'add_as_copy' || item.action === 'replace';
      if (!needs || texts.includes(fact.text)) continue;
      texts.push(fact.text);
    }
    const vectors = new Map<string, number[]>();
    for (let offset = 0; offset < texts.length; offset += 4) {
      const chunk = texts.slice(offset, offset + 4);
      const results = await Promise.all(chunk.map((text) => this.tryEmbed(tenantId, text)));
      chunk.forEach((text, index) => {
        const value = results[index];
        if (value) vectors.set(text, value);
      });
    }
    return vectors;
  }

  private tenantViews(tenantId: string, now: number): MemoryFactView[] {
    return this.runtime.facts.filter((fact) => fact.tenantId === tenantId).map((fact) => viewFact(fact, now));
  }

  private requireFact(tenantId: string, id: string): MemoryFact {
    const fact = this.runtime.facts.find((item) => item.id === id && item.tenantId === tenantId);
    if (!fact) throw fail(404, 'MEMORY_NOT_FOUND', '记忆不存在');
    return fact;
  }

  private assertFactQuota(tenantId: string): void {
    const count = this.runtime.facts.filter((fact) => fact.tenantId === tenantId).length;
    if (count >= MAX_FACTS_PER_TENANT)
      throw fail(409, 'MEMORY_LIMIT_REACHED', `长期记忆已达上限（${MAX_FACTS_PER_TENANT} 条），请先删除或清理`);
  }

  private removeFacts(targets: MemoryFact[]): void {
    if (targets.length === 0) return;
    const ids = new Set(targets.map((fact) => fact.id));
    for (const fact of targets) {
      const index = this.runtime.facts.indexOf(fact);
      if (index >= 0) this.runtime.facts.splice(index, 1);
      delete this.runtime.vectors[fact.id];
    }
    for (const fact of this.runtime.facts) {
      if (fact.conflictsWith.some((id) => ids.has(id))) fact.conflictsWith = fact.conflictsWith.filter((id) => !ids.has(id));
    }
  }

  private blockCount(tenantId: string): number {
    const prefix = `${tenantId}\0`;
    return Object.keys(this.runtime.blocks).filter((key) => key.startsWith(prefix)).length;
  }

  private async tryEmbed(tenantId: string, text: string): Promise<number[] | undefined> {
    if (!this.runtime.embedding()) return undefined;
    const vector = await this.runtime.embedText(tenantId, text.slice(0, 500));
    return Array.isArray(vector) && vector.length > 0 && vector.every((value) => typeof value === 'number' && Number.isFinite(value))
      ? vector
      : undefined;
  }
}
