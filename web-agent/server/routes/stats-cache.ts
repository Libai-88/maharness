/**
 * server/routes/stats-cache.ts —— 统计接口 L3 账本视图（双口径命中 + 真实反馈覆盖 + 按线路对账）。
 */
import type { CacheStats } from '../../kernel/plugin-api';

/** 真实命中率 = realTokens / (realTokens + realMissTokens)，一位小数百分比。 */
function realRateOf(cache: CacheStats): number {
  const total = cache.l3RealTokens + cache.l3RealMissTokens;
  return total > 0 ? Math.round((cache.l3RealTokens / total) * 1000) / 10 : 0;
}

/** 统计接口 cache.l3 视图：本地估算口径 + provider usage 确认口径 + L3 账本扩展字段。 */
export function cacheL3View(cache: CacheStats) {
  const reported = cache.l3ReportedRequests ?? 0;
  const absent = cache.l3AbsentRequests ?? 0;
  const totalRequests = reported + absent;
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
    feedbackCoverage: totalRequests > 0 ? Math.round((reported / totalRequests) * 1000) / 10 : 0,
    byProvider: cache.byProvider ?? [],
    realRate: realRateOf(cache),
  };
}
