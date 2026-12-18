import type { TraceStep } from '../../types';
import { fmtCount } from './trace-format';

/** 面板读到的统计口径（与 /api/trace/stats 返回一致） */
export interface TraceStats {
  trace: Record<string, number>;
  cache: Record<string, number>;
  l1Enabled: boolean;
}

/**
 * 耗时刻度：对数刻度，本屏最慢的一步占满，其余按 log1p 比例给出；
 * 0ms 也给一条细刻度，表示“这一步几乎是瞬间”，没耗时（undefined）则不画。
 */
export function traceScale(ms: number | undefined, maxMs: number): number {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0 || maxMs <= 0) return 0;
  return Math.min(1, Math.max(0.05, Math.log1p(ms) / Math.log1p(maxMs)));
}

/** 当前应展示的耗时：运行中按 now - ts 实时算，其余取 durationMs */
export function stepElapsed(step: TraceStep, now: number): number | undefined {
  if (step.status === 'running') return Math.max(0, now - step.ts);
  return step.durationMs;
}

export interface StepBreakdown {
  total: number;
  llm: number;
  tool: number;
  rest: number;
}

/** 步骤构成：只用 stats.trace 的真实计数，其余 = 总数 − LLM − 工具（钳到 ≥ 0） */
export function stepBreakdown(trace?: Record<string, number>): StepBreakdown {
  const total = Math.max(0, trace?.steps ?? 0);
  const llm = Math.max(0, Math.min(total, trace?.llmCalls ?? 0));
  const tool = Math.max(0, Math.min(total - llm, trace?.toolCalls ?? 0));
  return { total, llm, tool, rest: Math.max(0, total - llm - tool) };
}

export interface CacheReadout {
  rate: number;
  isReal: boolean;
  /** 原文说明（整句，单测与文档口径） */
  note: string;
  /** 说明按「·」拆开的小段：渲染时每段不折行，只在段间折行 */
  parts: string[];
}

/** 缓存命中率：L3 有真实 token 反馈就用真实值，否则退回 cacheHits 估算并如实标注 */
export function cacheReadout(stats: Pick<TraceStats, 'trace' | 'cache'>): CacheReadout {
  const cache = stats.cache ?? {};
  const trace = stats.trace ?? {};
  const realTokens = cache.l3RealTokens ?? 0;
  const realTotal = realTokens + (cache.l3RealMissTokens ?? 0);
  const l1 = cache.l1Hits ?? 0;
  const l2 = cache.l2Hits ?? 0;
  const isReal = realTotal > 0;
  const cacheHits = trace.cacheHits ?? 0;
  const rate = isReal
    ? Math.round((realTokens / realTotal) * 100)
    : cacheHits
      ? Math.min(100, Math.round((cacheHits / Math.max(1, (trace.llmCalls ?? 0) + cacheHits)) * 100))
      : 0;
  const parts = isReal
    ? [`L3 真实命中 ${fmtCount(realTokens)} tok`, `L1 ${l1}`, `L2 ${l2}`]
    : ['无 provider 命中反馈', `L1 ${l1}`, `L2 ${l2}`];
  return { rate, isReal, note: parts.join(' · '), parts };
}

export interface CostReadout {
  cost: string;
  note: string;
  parts: string[];
}

export function costReadout(trace?: Record<string, number>): CostReadout {
  const parts = [`输入 ${fmtCount(trace?.totalTokensIn ?? 0)}`, `输出 ${fmtCount(trace?.totalTokensOut ?? 0)}`];
  return { cost: `$${(trace?.totalCost ?? 0).toFixed(3)}`, note: parts.join(' · '), parts };
}
