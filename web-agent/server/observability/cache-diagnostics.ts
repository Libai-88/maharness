/**
 * 细粒度缓存失效原因诊断（补齐审计 3.9「缓存失效原因诊断不够细」P1 缺口）。
 * 基于真实 LLM trace 的 cacheChangeReason 分类统计分布、占比、未命中 token 估算与可执行调优建议。
 */

export interface CacheDiagnosticStep {
  ts: number;
  cacheChangeReason?: string;
  tokensIn?: number;
  tokensCached?: number;
  status?: string;
}

interface ReasonMeta {
  label: string;
  actionability: 'expected' | 'avoidable' | 'structural';
  advice: string;
}

const REASON_META: Record<string, ReasonMeta> = {
  initial: {
    label: '新会话或首轮冷启动',
    actionability: 'expected',
    advice: '首轮冷启动属于正常写入期，关注后续轮次是否开始命中缓存即可。',
  },
  'prefix-change': {
    label: '系统提示/工具定义/锚点前缀变化',
    actionability: 'avoidable',
    advice: '将动态时间、随机 ID、进度摘要移到 prompt 尾部，保持前部稳定前缀字节级一致。',
  },
  'system-changed': {
    label: '系统提示词变化',
    actionability: 'avoidable',
    advice: '避免在 system prompt 中嵌入逐轮变化的计数/时间戳，改用末尾 user/context 消息注入动态信息。',
  },
  'tools-changed': {
    label: '工具定义变化',
    actionability: 'avoidable',
    advice: '固定工具列表与 schema 字段顺序；目录预算重排或中途加载新工具会触发全量前缀失效。',
  },
  'context-changed': {
    label: '规则/人设等稳定上下文变化',
    actionability: 'avoidable',
    advice: '规则与人设在会话中途尽量不变；确需更新时集中批量变更，减少逐轮抖动。',
  },
  compaction: {
    label: '历史压缩重写前缀',
    actionability: 'structural',
    advice: '压缩必然重建上下文前缀；适当调大压缩触发阈值、保留稳定锚点段落可减少压缩频率。',
  },
  'model-switch': {
    label: '切换模型线路',
    actionability: 'structural',
    advice: '不同模型的缓存池互相隔离，避免频繁模型路由抖动或按会话粘性路由。',
  },
  'provider-switch': {
    label: '切换供应商线路',
    actionability: 'structural',
    advice: '跨供应商缓存不共享，故障转移后属预期回冷，可通过粘性重试减少非必要线路切换。',
  },
  unknown: {
    label: '未分类前缀变化',
    actionability: 'avoidable',
    advice: '检查 provider 返回 cache_feedback 或请求体前缀指纹记录以进一步定位。',
  },
};

export interface CacheReasonBucket {
  reason: string;
  label: string;
  actionability: 'expected' | 'avoidable' | 'structural';
  count: number;
  sharePct: number;
  estimatedUncachedTokens: number;
  lastSeenAt?: number;
  advice: string;
}

export interface CacheInvalidationDiagnosis {
  totalEvents: number;
  avoidableEvents: number;
  avoidablePct: number;
  topReason: string | null;
  summary: string;
  buckets: CacheReasonBucket[];
}

function metaOf(reason: string): { key: string; meta: ReasonMeta } {
  const found = REASON_META[reason];
  if (found) return { key: reason, meta: found };
  return { key: 'unknown', meta: REASON_META.unknown };
}

/** 聚合 cacheChangeReason 分布（只统计非首轮或有明确变化原因的步骤）。 */
export function diagnoseCacheInvalidation(steps: readonly CacheDiagnosticStep[]): CacheInvalidationDiagnosis {
  const map = new Map<string, CacheReasonBucket>();
  let total = 0;
  let avoidable = 0;
  for (const step of steps) {
    const rawReason = (step.cacheChangeReason ?? '').trim();
    if (!rawReason) continue;
    const { key, meta } = metaOf(rawReason);
    const bucket = map.get(key) ?? {
      reason: key,
      label: meta.label,
      actionability: meta.actionability,
      count: 0,
      sharePct: 0,
      estimatedUncachedTokens: 0,
      advice: meta.advice,
    };
    bucket.count++;
    const inTok = step.tokensIn ?? 0;
    const cached = Math.min(inTok, step.tokensCached ?? 0);
    bucket.estimatedUncachedTokens += Math.max(0, inTok - cached);
    if (!bucket.lastSeenAt || step.ts > bucket.lastSeenAt) bucket.lastSeenAt = step.ts;
    map.set(key, bucket);
    total++;
    if (meta.actionability === 'avoidable') avoidable++;
  }
  const buckets = [...map.values()]
    .map((b) => ({ ...b, sharePct: total > 0 ? Math.round((b.count / total) * 1000) / 10 : 0 }))
    .sort((a, b) => b.count - a.count);
  const avoidablePct = total > 0 ? Math.round((avoidable / total) * 1000) / 10 : 0;
  const top = buckets[0]?.label ?? null;
  const summary =
    total === 0
      ? '当前 trace 窗口内暂无缓存变化/失效原因记录（部分供应商不返回显式变化标签）。'
      : `共记录 ${total} 次前缀变化事件，其中可避免的前缀抖动占 ${avoidablePct}%${top ? `，最主要原因是「${top}」` : ''}。`;
  return { totalEvents: total, avoidableEvents: avoidable, avoidablePct, topReason: top, summary, buckets };
}
