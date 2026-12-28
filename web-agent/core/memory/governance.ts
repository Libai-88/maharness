import { memoryAdminHelpers as h } from './admin-helpers';
import { candidateStats, candidateVectorKey, cloneCandidateView, requirePendingCandidate } from './candidate-utils';
import { applyEmbeddingPatch, embeddingViewOf, testEmbeddingDraft } from './embedding-ops';
import type { EmbeddingVaultAccess, MemoryEmbeddingView } from './embedding-types';
import { memoryFail as fail } from './errors';
import type { ForgetKeepOptions, ForgetQueueListResult, ForgetScanOptions, MemoryForgetItem } from './forget-types';
import { forgetQueueItem, keepForgetItem, listForgetItems, scanForgetQueue } from './forget-queue';
import { extractMemoryCandidatesFromText, userMessageContents } from './extract-rules';
import { runLlmMemoryBenchmark, runRuleMemoryBenchmark, type MemoryBenchmarkReport } from './eval-benchmark';
import { applyPreparedExtraction, prepareExtraction } from './governance-extract';
import type { MemoryLlmComplete } from './llm-extract';
import {
  parseCandidateQuery,
  parseExtractInput,
  parseForgetKeepOptions,
  parseForgetScanOptions,
  parsePolicyPatch,
  parsePromoteOptions,
} from './governance-input';
import { analyzeCandidateSync, promoteCandidateSync } from './governance-promote';
import type {
  MemoryCandidate,
  MemoryCandidateListResult,
  MemoryCandidateQuery,
  MemoryExtractInput,
  MemoryExtractResult,
  MemoryGovernanceOverview,
  MemoryGovernancePolicy,
  MemoryPromotionResult,
} from './governance-types';
import type { MemoryRuntime } from './runtime';

const { emptyTenantGuard, viewFact } = h;
const LLM_CUE =
  /(?:记住|记下|记一下|以后|下次|永远|一直|别忘|偏好|喜欢|讨厌|习惯|决定|改用|不要|禁止|必须|我叫|我是|我的名字|住在|来自|remember|prefer|always|never|my name)/i;

export class MemoryGovernanceService {
  private hookBusy = false;

  constructor(
    private readonly runtime: MemoryRuntime,
    private readonly now: () => number = Date.now,
    private readonly llm?: MemoryLlmComplete,
  ) {}

  overview(tenantIdInput: string): MemoryGovernanceOverview {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const now = this.now();
    const listed = this.listCandidates(tenantId, { status: 'all', limit: 50 });
    const forget = listForgetItems(this.runtime, tenantId);
    return {
      candidates: { items: listed.candidates, total: listed.total, stats: listed.stats },
      forget,
      embedding: this.runtime.embeddingView(tenantId, now),
      policy: this.getPolicy(),
      totals: { pendingCandidates: listed.stats.pending, pendingForget: forget.stats.pending, conflicts: listed.stats.conflicts },
    };
  }

  getPolicy(): MemoryGovernancePolicy {
    return { ...this.runtime.policy };
  }

  updatePolicy(tenantIdInput: string, input: unknown): MemoryGovernancePolicy {
    emptyTenantGuard(tenantIdInput);
    const next = parsePolicyPatch(this.runtime.policy, input);
    this.runtime.transaction(() => Object.assign(this.runtime.policy, next));
    return { ...this.runtime.policy };
  }

  listCandidates(tenantIdInput: string, rawQuery: Record<string, unknown> = {}): MemoryCandidateListResult {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const query: MemoryCandidateQuery = parseCandidateQuery(rawQuery);
    const all = this.runtime.candidates.filter((candidate) => candidate.tenantId === tenantId);
    const needle = (query.q ?? '').toLowerCase();
    const filtered = all
      .filter((candidate) => (query.status === 'all' || !query.status ? true : candidate.status === query.status))
      .filter((candidate) => !query.kind || candidate.kind === query.kind)
      .filter((candidate) => !needle || candidate.text.toLowerCase().includes(needle))
      .sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.score - a.score || b.updatedAt - a.updatedAt);
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 50;
    return {
      candidates: filtered.slice(offset, offset + limit).map(cloneCandidateView),
      total: filtered.length,
      stats: candidateStats(all),
    };
  }

  async extract(tenantIdInput: string, input: MemoryExtractInput | unknown): Promise<MemoryExtractResult> {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const parsed = parseExtractInput(input);
    const now = this.now();
    const prepared = await prepareExtraction(this.runtime, tenantId, parsed, now, {
      ...(this.llm ? { llm: this.llm } : {}),
    });
    const sync = this.runtime.transaction(() => applyPreparedExtraction(this.runtime, tenantId, parsed, prepared, now));
    const promoted: MemoryPromotionResult[] = [];
    if (parsed.autoPromote) {
      for (const id of sync.pendingIds) {
        const candidate = this.runtime.candidates.find((item) => item.id === id && item.tenantId === tenantId);
        if (!candidate || candidate.status !== 'pending' || candidate.score < this.runtime.policy.promoteThreshold) continue;
        try {
          promoted.push(await this.promoteInternal(tenantId, id, { pinned: false, auto: true }));
        } catch (error) {
          if (!(error instanceof Error && 'code' in error)) throw error;
        }
      }
    }
    const stats = candidateStats(this.runtime.candidates.filter((candidate) => candidate.tenantId === tenantId));
    const refresh = (item: MemoryCandidate): MemoryCandidate => {
      const latest = this.runtime.candidates.find((candidate) => candidate.id === item.id && candidate.tenantId === tenantId);
      return cloneCandidateView(latest ?? item);
    };
    return {
      created: sync.result.created.map(refresh),
      updated: sync.result.updated.map(refresh),
      skipped: sync.result.skipped,
      promoted,
      counts: {
        created: sync.result.created.length,
        updated: sync.result.updated.length,
        skipped: sync.result.skipped.length,
        promoted: promoted.filter((item) => item.outcome === 'promoted').length,
        conflicts: stats.conflicts,
      },
      extraction: sync.result.extraction,
    };
  }

  async promote(tenantIdInput: string, id: string, input: unknown = {}): Promise<MemoryPromotionResult> {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const options = parsePromoteOptions(input, this.now());
    requirePendingCandidate(this.runtime, tenantId, id);
    return this.promoteInternal(tenantId, id, options);
  }

  private async promoteInternal(
    tenantId: string,
    id: string,
    options: ReturnType<typeof parsePromoteOptions>,
  ): Promise<MemoryPromotionResult> {
    const candidate = requirePendingCandidate(this.runtime, tenantId, id);
    const cached = this.runtime.vectors[candidateVectorKey(id)];
    const vector = cached ?? (await this.runtime.embedText(tenantId, candidate.text));
    return this.runtime.transaction(() => promoteCandidateSync(this.runtime, tenantId, id, options, vector, this.now()));
  }

  reject(tenantIdInput: string, id: string, reasonInput?: unknown): MemoryCandidate {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const reason = typeof reasonInput === 'string' && reasonInput.trim() ? reasonInput.trim().slice(0, 120) : '用户拒绝';
    return this.runtime.transaction(() => {
      const candidate = requirePendingCandidate(this.runtime, tenantId, id);
      candidate.status = 'rejected';
      candidate.statusReason = reason;
      candidate.updatedAt = this.now();
      delete this.runtime.vectors[candidateVectorKey(candidate.id)];
      return cloneCandidateView(candidate);
    });
  }

  async analyze(tenantIdInput: string): Promise<{ analyzed: number; conflicts: number; candidates: MemoryCandidate[] }> {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const pending = this.runtime.candidates.filter((candidate) => candidate.tenantId === tenantId && candidate.status === 'pending');
    const vectors = new Map<string, number[] | undefined>();
    for (const candidate of pending) {
      const cached = this.runtime.vectors[candidateVectorKey(candidate.id)];
      vectors.set(candidate.id, cached ?? (await this.runtime.embedText(tenantId, candidate.text)));
    }
    const conflicts = this.runtime.transaction(() => {
      let total = 0;
      for (const candidate of pending) {
        if (analyzeCandidateSync(this.runtime, tenantId, candidate, vectors.get(candidate.id), this.now()) > 0) total += 1;
      }
      return total;
    });
    return { analyzed: pending.length, conflicts, candidates: pending.map(cloneCandidateView) };
  }

  listForgetQueue(tenantIdInput: string): ForgetQueueListResult {
    return listForgetItems(this.runtime, emptyTenantGuard(tenantIdInput));
  }

  scanForgetQueue(tenantIdInput: string, input: unknown = {}): ForgetQueueListResult & { created: number; updated: number } {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const options: ForgetScanOptions = parseForgetScanOptions(input);
    const result = this.runtime.transaction(() => scanForgetQueue(this.runtime, tenantId, options, this.now()));
    return { ...listForgetItems(this.runtime, tenantId), created: result.created, updated: result.updated };
  }

  keepForgetItem(tenantIdInput: string, id: string, input: unknown = {}): MemoryForgetItem {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const options: ForgetKeepOptions = parseForgetKeepOptions(input);
    return this.runtime.transaction(() => keepForgetItem(this.runtime, tenantId, id, options, this.now()));
  }

  forgetItem(tenantIdInput: string, id: string): { item: MemoryForgetItem; fact: ReturnType<typeof viewFact> } {
    const tenantId = emptyTenantGuard(tenantIdInput);
    const now = this.now();
    const result = this.runtime.transaction(() => forgetQueueItem(this.runtime, tenantId, id, now));
    return { item: result.item, fact: viewFact(result.fact, now) };
  }

  getEmbedding(tenantIdInput: string): MemoryEmbeddingView {
    return embeddingViewOf(this.runtime, emptyTenantGuard(tenantIdInput), this.now());
  }

  updateEmbedding(tenantIdInput: string, patch: unknown): MemoryEmbeddingView {
    const tenantId = emptyTenantGuard(tenantIdInput);
    return applyEmbeddingPatch(this.runtime, tenantId, patch, this.now());
  }

  testEmbedding(patch: unknown, tenantIdInput = 'default') {
    const tenantId = emptyTenantGuard(tenantIdInput);
    return testEmbeddingDraft(this.runtime, patch, tenantId);
  }

  setEmbeddingVault(vault: EmbeddingVaultAccess | undefined): void {
    this.runtime.setEmbeddingVault(vault);
  }

  /** 离线记忆抽取质量评测：规则基线零成本；LLM 模式需要已注入对话模型。 */
  async runBenchmark(tenantIdInput: string, input: unknown = {}): Promise<MemoryBenchmarkReport> {
    emptyTenantGuard(tenantIdInput);
    const body = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const mode = body.mode === undefined ? 'rule' : body.mode;
    if (mode === 'rule') return runRuleMemoryBenchmark();
    if (mode !== 'llm') throw fail(400, 'MEMORY_BENCHMARK_INVALID', '评测模式只支持 rule 或 llm');
    if (!this.llm) throw fail(503, 'MEMORY_LLM_UNAVAILABLE', '未配置可用的对话模型，无法运行 LLM 抽取评测');
    return runLlmMemoryBenchmark(this.llm);
  }

  /** 对话 after_llm 钩子入口：受策略开关与信号预筛保护，避免无信号消息反复落盘。 */
  async extractFromHook(
    tenantId: string,
    messages: { role?: string; content?: string; id?: string; context?: { source?: string } }[],
    meta: { sessionId?: string; runId?: string },
  ): Promise<void> {
    if (this.hookBusy || !this.runtime.policy.autoExtract) return;
    const recent = messages.slice(-6);
    const contents = userMessageContents(recent);
    const mode = this.runtime.policy.extractMode;
    const hasRuleSignal = contents.some((content) => extractMemoryCandidatesFromText(content).items.length > 0);
    const hasLlmCue = mode !== 'rule' && contents.some((content) => LLM_CUE.test(content));
    if (!hasRuleSignal && !hasLlmCue) return;
    this.hookBusy = true;
    try {
      await this.extract(tenantId, {
        messages: recent as MemoryExtractInput['messages'],
        ...(meta.sessionId ? { sessionId: meta.sessionId } : {}),
        ...(meta.runId ? { runId: meta.runId } : {}),
        autoPromote: this.runtime.policy.autoPromote,
      });
    } catch (error) {
      if (!(error instanceof Error && 'status' in error)) throw error;
    } finally {
      this.hookBusy = false;
    }
  }
}
