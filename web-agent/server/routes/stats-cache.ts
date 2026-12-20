/**
 * server/routes/stats-cache.ts —— 统计接口 L3 账本视图（双口径命中 + 真实反馈覆盖 + 按线路/运行对账 + 归因洞察）。
 */
import type { CacheStats } from '../../kernel/plugin-api';
import type { RunRecord } from '../../kernel/run';

/** 真实命中率 = realTokens / (realTokens + realMissTokens)，一位小数百分比。 */
function realRateOf(cache: CacheStats): number {
  const total = cache.l3RealTokens + cache.l3RealMissTokens;
  return total > 0 ? Math.round((cache.l3RealTokens / total) * 1000) / 10 : 0;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export interface CacheInsightStep {
  traceId?: string;
  sessionId?: string;
  ts?: number;
  turn?: number;
  cacheFeedback?: string;
  tokensIn?: number;
  tokensCached?: number;
  cacheChangeReason?: string;
}

interface FirstRequestSample {
  traceId: string;
  sessionId?: string;
  ts: number;
  cacheRead: number;
  inputTokens: number;
}

interface CacheFeedbackAlert {
  status: 'none' | 'ok' | 'watch' | 'alert';
  coverage: number;
  reportedRequests: number;
  absentRequests: number;
  message: string;
}

interface CacheRateDropInsight {
  dropped: boolean;
  recentRate: number;
  previousRate: number;
  delta: number;
  changeReason?: string;
  causeLabel: string;
  summary: string;
  recentSamples: number;
  previousSamples: number;
}

interface CacheFirstRequestInsight {
  rate: number;
  cacheRead: number;
  inputTokens: number;
  runs: number;
  summary: string;
}

interface CacheInsights {
  feedback: CacheFeedbackAlert;
  rateDrop: CacheRateDropInsight;
  firstRequest: CacheFirstRequestInsight;
}

const CHANGE_REASON_LABELS: Record<string, string> = {
  initial: '新会话或首轮冷启动',
  'prefix-change': '系统提示、工具定义或上下文锚点变化，前缀指纹已变',
  'system-changed': '系统提示词变化',
  'tools-changed': '工具定义（tools payload）变化',
  'context-changed': '稳定上下文（人设/规则等）变化',
  compaction: '历史压缩重写了前缀',
  'model-switch': '切换了模型线路',
  'provider-switch': '切换了供应商线路',
};

function feedbackInsight(cache: CacheStats): CacheFeedbackAlert {
  const reportedRequests = cache.l3ReportedRequests ?? 0;
  const absentRequests = cache.l3AbsentRequests ?? 0;
  const total = reportedRequests + absentRequests;
  const coverage = total > 0 ? round1((reportedRequests / total) * 100) : 0;
  if (total === 0) {
    return {
      status: 'none',
      coverage: 0,
      reportedRequests,
      absentRequests,
      message: '暂无 provider 缓存反馈，命中率暂以本地估算口径展示。',
    };
  }
  if (total >= 5 && coverage < 50) {
    return {
      status: 'alert',
      coverage,
      reportedRequests,
      absentRequests,
      message: `缓存反馈覆盖率仅 ${coverage}%，命中率可能被低估：请检查模型画像 usagePaths 或供应商是否回传缓存字段。`,
    };
  }
  if (total >= 5 && coverage < 80) {
    return {
      status: 'watch',
      coverage,
      reportedRequests,
      absentRequests,
      message: `缓存反馈覆盖率 ${coverage}%，仍有 ${absentRequests} 次调用未回传缓存字段。`,
    };
  }
  return { status: 'ok', coverage, reportedRequests, absentRequests, message: `缓存反馈覆盖率 ${coverage}%，账本口径可信。` };
}

function reportedSteps(steps: CacheInsightStep[]): CacheInsightStep[] {
  return steps.filter((step) => step.cacheFeedback === 'reported' && (step.tokensIn ?? 0) > 0);
}

function hitRateOf(steps: CacheInsightStep[]): number {
  let hit = 0;
  let total = 0;
  for (const step of steps) {
    const tokensIn = Math.max(0, step.tokensIn ?? 0);
    const cached = Math.min(tokensIn, Math.max(0, step.tokensCached ?? 0));
    hit += cached;
    total += tokensIn;
  }
  return total > 0 ? round1((hit / total) * 100) : 0;
}

function latestReason(steps: CacheInsightStep[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const reason = steps[i]?.cacheChangeReason;
    if (reason) return reason;
  }
  return undefined;
}

function rateDropInsight(allSteps: CacheInsightStep[]): CacheRateDropInsight {
  const steps = reportedSteps(allSteps);
  const recent = steps.slice(-5);
  const previous = steps.slice(-10, -5);
  const recentRate = hitRateOf(recent);
  const previousRate = hitRateOf(previous);
  const recentSamples = recent.length;
  const previousSamples = previous.length;
  if (recentSamples < 3 || previousSamples < 3) {
    return {
      dropped: false,
      recentRate,
      previousRate,
      delta: 0,
      causeLabel: '样本不足',
      summary: `有反馈调用样本不足（近期 ${recentSamples} 次 / 前期 ${previousSamples} 次），暂不判断命中率骤降。`,
      recentSamples,
      previousSamples,
    };
  }
  const delta = round1(previousRate - recentRate);
  const dropped = delta >= 15;
  if (!dropped) {
    const trend = delta > 0 ? `回升 ${delta}` : delta < 0 ? `回落 ${Math.abs(delta)}` : '持平';
    return {
      dropped: false,
      recentRate,
      previousRate,
      delta,
      causeLabel: '走势平稳',
      summary: `近期真实命中率 ${recentRate}%，较前 ${previousRate}% ${trend} 个百分点。`,
      recentSamples,
      previousSamples,
    };
  }
  const changeReason = latestReason(recent) ?? latestReason(steps.slice(-10));
  const causeLabel = changeReason ? (CHANGE_REASON_LABELS[changeReason] ?? changeReason) : '未记录原因（可能为缓存过期或路由波动）';
  return {
    dropped: true,
    recentRate,
    previousRate,
    delta,
    ...(changeReason ? { changeReason } : {}),
    causeLabel,
    summary: `近期真实命中率从 ${previousRate}% 降至 ${recentRate}%（-${delta} 个百分点）：${causeLabel}`,
    recentSamples,
    previousSamples,
  };
}

/** 每条顶层 Run 的首个有反馈 LLM 请求（用于跨 Run 首请求命中率与按运行下钻）。 */
function firstRequestSamples(steps: CacheInsightStep[], runIds?: Set<string>): Map<string, FirstRequestSample> {
  const map = new Map<string, FirstRequestSample>();
  for (const step of steps) {
    if (!step.traceId) continue;
    if (runIds && !runIds.has(step.traceId)) continue;
    if (step.cacheFeedback !== 'reported' || (step.tokensIn ?? 0) <= 0) continue;
    const inputTokens = Math.max(0, step.tokensIn ?? 0);
    const cacheRead = Math.min(inputTokens, Math.max(0, step.tokensCached ?? 0));
    const candidate: FirstRequestSample = {
      traceId: step.traceId,
      ...(step.sessionId ? { sessionId: step.sessionId } : {}),
      ts: step.ts ?? 0,
      cacheRead,
      inputTokens,
    };
    const existing = map.get(step.traceId);
    if (!existing || candidate.ts < existing.ts) map.set(step.traceId, candidate);
  }
  return map;
}

function firstRequestInsight(samples: Map<string, FirstRequestSample>, runs?: RunRecord[]): CacheFirstRequestInsight {
  const sessionByRun = new Map((runs ?? []).map((run) => [run.id, run.sessionId]));
  const bySession = new Map<string, FirstRequestSample[]>();
  for (const sample of samples.values()) {
    const session = sample.sessionId ?? sessionByRun.get(sample.traceId) ?? sample.traceId;
    const list = bySession.get(session) ?? [];
    list.push(sample);
    bySession.set(session, list);
  }
  let cacheRead = 0;
  let inputTokens = 0;
  let count = 0;
  for (const list of bySession.values()) {
    // 同一会话的首个 Run 是冷启动；统计后续 Run 的首请求是否吃到上一 Run 的前缀缓存。
    for (const sample of list.sort((a, b) => a.ts - b.ts).slice(1)) {
      cacheRead += sample.cacheRead;
      inputTokens += sample.inputTokens;
      count += 1;
    }
  }
  const rate = inputTokens > 0 ? round1((cacheRead / inputTokens) * 100) : 0;
  return {
    rate,
    cacheRead,
    inputTokens,
    runs: count,
    summary:
      count > 0
        ? `跨 Run 首请求命中率 ${rate}%（${count} 次续跑首请求：读 ${cacheRead} / 输入 ${inputTokens} tokens）。`
        : '暂无可对比的跨 Run 首请求样本（同一会话至少需要两次运行）。',
  };
}

export function cacheInsightsView(cache: CacheStats, steps: CacheInsightStep[], runs?: RunRecord[]): CacheInsights {
  const runIds = runs?.length ? new Set(runs.map((run) => run.id)) : undefined;
  return {
    feedback: feedbackInsight(cache),
    rateDrop: rateDropInsight(steps),
    firstRequest: firstRequestInsight(firstRequestSamples(steps, runIds), runs),
  };
}

function cacheRunRows(runs: RunRecord[], samples: Map<string, FirstRequestSample>) {
  return runs
    .filter(
      (run) =>
        run.cacheNetSaved !== undefined ||
        run.cacheGrossSaved !== undefined ||
        run.cacheFeedback !== undefined ||
        run.tokensCached !== undefined ||
        run.cacheWriteTokens !== undefined,
    )
    .sort(
      (a, b) =>
        (b.cacheNetSaved ?? 0) - (a.cacheNetSaved ?? 0) || (b.cacheGrossSaved ?? 0) - (a.cacheGrossSaved ?? 0) || b.createdAt - a.createdAt,
    )
    .slice(0, 10)
    .map((run) => ({
      runId: run.id,
      sessionId: run.sessionId,
      objective: run.objective.slice(0, 80),
      providerId: run.providerId,
      model: run.model,
      status: run.status,
      createdAt: run.createdAt,
      tokensCached: run.tokensCached ?? 0,
      tokensCacheMiss: run.tokensCacheMiss ?? 0,
      cacheWriteTokens: run.cacheWriteTokens ?? 0,
      cacheFeedback: run.cacheFeedback ?? { reported: 0, absent: 0 },
      cacheGrossSaved: run.cacheGrossSaved ?? 0,
      cacheNetSaved: run.cacheNetSaved ?? 0,
      cacheWritePremium: run.cacheWritePremium ?? 0,
      firstCacheRead: samples.get(run.id)?.cacheRead ?? 0,
      firstInputTokens: samples.get(run.id)?.inputTokens ?? 0,
    }));
}

/** 统计接口 cache.l3 视图：本地估算口径 + provider usage 确认口径 + L3 账本扩展字段。 */
export function cacheL3View(cache: CacheStats, runs: RunRecord[] = [], llmSteps: CacheInsightStep[] = []) {
  const reported = cache.l3ReportedRequests ?? 0;
  const absent = cache.l3AbsentRequests ?? 0;
  const totalRequests = reported + absent;
  const runIds = runs.length ? new Set(runs.map((run) => run.id)) : undefined;
  const samples = firstRequestSamples(llmSteps, runIds);
  return {
    hits: cache.l3Hits,
    tokens: cache.l3Tokens,
    realHits: cache.l3RealHits,
    realTokens: cache.l3RealTokens,
    realMissTokens: cache.l3RealMissTokens,
    reportedRequests: reported,
    absentRequests: absent,
    inputTokens: cache.l3InputTokens ?? 0,
    cacheWriteTokens: cache.l3CacheWriteTokens ?? 0,
    grossSaved: cache.l3GrossSaved ?? 0,
    writePremium: cache.l3WritePremium ?? 0,
    netSaved: cache.l3NetSaved ?? 0,
    feedbackCoverage: totalRequests > 0 ? round1((reported / totalRequests) * 100) : 0,
    byProvider: cache.byProvider ?? [],
    byRun: cacheRunRows(runs, samples),
    insights: cacheInsightsView(cache, llmSteps, runs),
    realRate: realRateOf(cache),
  };
}
