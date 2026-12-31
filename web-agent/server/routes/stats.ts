/**
 * server/routes/stats.ts —— 统计（上下文用量 / 缓存命中率 / 总体概览）
 */
import type { Express, Request, Response } from 'express';
import { tenantIdOf, type RouteDeps } from './shared';
import { tenantStorageBytes } from '../tenant-quota';
import { DEFAULT_CONTEXT_TOKENS } from '../../kernel/config';
import { cacheL3View } from './stats-cache';

type Rate = { hits: number; misses: number; rate: number };

function hitRate(hits: number, misses: number): Rate {
  const total = hits + misses;
  return { hits, misses, rate: total > 0 ? Math.round((hits / total) * 1000) / 10 : 0 };
}

function handleClearCache(kernel: RouteDeps['kernel'], req: Request, res: Response): void {
  const tenantId = tenantIdOf(req);
  const scope = req.body?.scope === 'l1' ? 'l1' : req.body?.scope === 'l2' ? 'l2' : 'all';
  const removed = kernel.cache.clearScope({ tenantId, l1: scope !== 'l2', l2: scope !== 'l1' });
  res.json({ ok: true, tenantId, scope, removed });
}

function buildPerSessionStats(deps: RouteDeps, tenantId: string, maxCtx: number) {
  // 每会话：消息量 / 成本 / 估算上下文用量（与预算对比）/ 截断次数
  // M1 聚合下推：tokens/cost/消息数/截断计数全部来自 SQL GROUP BY（db.aggregateSessions），
  // 不再逐会话 listMessages 全量拉 content。estimatedTokens 无法在 SQL 里区分 CJK
  //（estimateTokens = CJK数 + 非CJK/4），改用聚合字符数 /2 近似（全中文上界 1.0、
  // 全英文下界 0.25 的折中）——仅用于 contextUsage 粗展示，精确计费走 tokens 聚合。
  const agg = new Map(deps.store.aggregateSessions(tenantId).map((a) => [a.sessionId, a]));
  return deps.store.listSessions(tenantId).map((s) => {
    const a = agg.get(s.id);
    const estimatedTokens = Math.ceil((a?.chars ?? 0) / 2);
    return {
      id: s.id,
      title: s.title,
      mode: s.mode,
      messages: a?.messages ?? 0,
      tokensIn: a?.tokensIn ?? 0,
      tokensOut: a?.tokensOut ?? 0,
      cost: a?.cost ?? 0,
      estimatedTokens,
      contextBudget: maxCtx,
      contextUsage: Math.min(999, Math.round((estimatedTokens / Math.max(maxCtx, 1)) * 1000) / 10),
      truncated: (a?.truncations ?? 0) > 0,
      truncations: a?.truncations ?? 0,
    };
  });
}

function buildQualityStats(kernel: RouteDeps['kernel']) {
  // F：上下文质量监控（context rot 诊断）——从环形缓冲的系统步骤聚合近端上下文事件：
  //   injections=context provider 注入次数；compactions=LLM 摘要压缩次数；
  //   truncations=截断次数；modelRoutes=模型路由次数；reasoningHints=思考预算降级次数。
  //   toolDefinitions/toolDefBytes：当前暴露给 LLM 的工具数量与描述体积（confusion 风险信号）。
  const sysSteps = kernel.trace.query(undefined, { type: 'system' });
  const countByName = (name: string): number => sysSteps.filter((s) => s.name === name).length;
  const toolDefs = kernel.plugins.tools();
  return {
    injections: countByName('context-inject'),
    compactions: countByName('上下文压缩'),
    truncations: countByName('上下文截断'),
    modelRoutes: countByName('model-route'),
    reasoningHints: countByName('reasoning-budget'),
    toolDefinitions: toolDefs.length,
    toolDefBytes: toolDefs.reduce((s, t) => s + (t.description?.length ?? 0) + JSON.stringify(t.parameters ?? {}).length, 0),
  };
}

function buildEcosystemStats(deps: RouteDeps, kernel: RouteDeps['kernel'], tenantId: string) {
  const pluginList = kernel.plugins.list();
  const mcpService = kernel.plugins.resolveService('service:mcp-status') as { snapshot?: () => unknown } | undefined;
  const tenantRecord = deps.store.getTenant(tenantId);
  const storageLimit = tenantRecord?.maxStorageBytes ?? 0;
  return {
    tenant: {
      id: tenantId,
      sessions: deps.store.countSessions(tenantId),
      storageBytes: storageLimit > 0 ? tenantStorageBytes(kernel.config.get<string>('sandboxRoot', kernel.rootDir), tenantId) : 0,
      maxStorageBytes: storageLimit,
    },
    plugins: {
      total: pluginList.length,
      started: pluginList.filter((item) => item.state === 'started').length,
      error: pluginList.filter((item) => item.state === 'error').length,
      watched: pluginList.filter((item) => item.watched).length,
    },
    diagnostics: kernel.plugins.diagnostics().slice(0, 8),
    mcp: mcpService?.snapshot?.() ?? null,
  };
}

function buildCacheStats(deps: RouteDeps, kernel: RouteDeps['kernel'], tenantId: string) {
  const cache = kernel.cache.stats();
  // 综合命中率口径（v3.3 修正）：L1/L2/L3 不同质（语义跳过调用/工具结果复用/prompt 前缀折扣），
  // 直接加总做分母会超过 100%——single number 改用纯 L1 请求命中率；served 保留节省次数的加总计数。
  const served = cache.l1Hits + cache.l2Hits + cache.l3Hits;
  const l1Total = cache.l1Hits + cache.l1Misses;
  return {
    l1Enabled: kernel.cache.l1Enabled,
    // E1：把真实生效阈值暴露给前端——此前 UI 硬编码 0.85（而 0.85 恰是缓存体系设计文档实测否决的值）。
    l1Threshold: kernel.config.get<number>('cache.l1Threshold', 0.58),
    l2TtlMin: kernel.config.get<number>('cache.l2TtlMin', 30),
    l1: hitRate(cache.l1Hits, cache.l1Misses),
    l2: hitRate(cache.l2Hits, cache.l2Misses),
    // L3 双口径：估算（相邻调用公共前缀 token）+ 真实（provider usage 确认的缓存命中 token）。
    l3: cacheL3View(cache, deps.store.runs.list(tenantId), kernel.trace.query(undefined, { type: 'llm_call' })),
    savedCost: cache.savedCost,
    // CT-07：不同缓存层的收益不可直接相加，按收益类型分别报告，并保留原始计数以便复算。
    metrics: {
      hits: { l1: cache.l1Hits, l2: cache.l2Hits, l3Estimated: cache.l3Hits, l3Provider: cache.l3RealHits },
      avoidedCalls: { llm: cache.l1Hits, tool: cache.l2Hits },
      tokensSaved: { l3Estimated: cache.l3Tokens, l3Provider: cache.l3RealTokens },
      costSaved: cache.savedCost,
    },
    overall: {
      served,
      total: l1Total,
      rate: l1Total > 0 ? Math.round((cache.l1Hits / l1Total) * 1000) / 10 : 0,
    },
  };
}

function buildStatsPayload(deps: RouteDeps, kernel: RouteDeps['kernel'], tenantId: string) {
  const trace = kernel.trace.stats();
  const overview = deps.store.statsOverview(tenantId);
  const maxCtx = kernel.config.get<number>('context.maxTokens', DEFAULT_CONTEXT_TOKENS);
  return {
    overview: { ...overview, cacheHitSteps: trace.cacheHits },
    process: {
      steps: trace.steps,
      llmCalls: trace.llmCalls,
      toolCalls: trace.toolCalls,
      tokensIn: trace.totalTokensIn,
      tokensOut: trace.totalTokensOut,
      cost: trace.totalCost,
    },
    context: { maxTokens: maxCtx, perSession: buildPerSessionStats(deps, tenantId, maxCtx), quality: buildQualityStats(kernel) },
    taskProfile: kernel.budget.taskProfile(),
    ecosystem: buildEcosystemStats(deps, kernel, tenantId),
    cache: buildCacheStats(deps, kernel, tenantId),
  };
}

export function registerStatsRoutes(app: Express, deps: RouteDeps): void {
  const { kernel } = deps;
  app.post('/api/cache/clear', (req, res) => handleClearCache(kernel, req, res));
  app.get('/api/stats', (req, res) => res.json(buildStatsPayload(deps, kernel, tenantIdOf(req))));
}
