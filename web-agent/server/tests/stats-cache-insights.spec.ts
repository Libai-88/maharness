import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CacheStats } from '../../kernel/cache-types';
import type { RunRecord } from '../../kernel/run';
import { cacheInsightsView, cacheL3View, type CacheInsightStep } from '../routes/stats-cache';

function cache(overrides: Partial<CacheStats> = {}): CacheStats {
  return {
    l1Hits: 0,
    l1Misses: 0,
    l2Hits: 0,
    l2Misses: 0,
    l3Hits: 0,
    l3Tokens: 0,
    l3RealHits: 0,
    l3RealTokens: 0,
    l3RealMissTokens: 0,
    savedCost: 0,
    l3ReportedRequests: 0,
    l3AbsentRequests: 0,
    l3InputTokens: 0,
    l3CacheWriteTokens: 0,
    l3GrossSaved: 0,
    l3WritePremium: 0,
    l3NetSaved: 0,
    ...overrides,
  };
}

function step(tokensIn: number, tokensCached: number, reason?: string): CacheInsightStep {
  return {
    cacheFeedback: 'reported',
    tokensIn,
    tokensCached,
    ...(reason ? { cacheChangeReason: reason } : {}),
  };
}

function run(overrides: Partial<RunRecord>): RunRecord {
  return {
    id: 'run-x',
    sessionId: 'session-x',
    objective: '检查缓存账本',
    status: 'completed',
    providerId: 'deepseek',
    model: 'deepseek-chat',
    createdAt: 1,
    ...overrides,
  } as RunRecord;
}

test('反馈覆盖率按阈值给出 none / alert / watch / ok', () => {
  assert.equal(cacheInsightsView(cache(), []).feedback.status, 'none');
  assert.equal(cacheInsightsView(cache({ l3ReportedRequests: 4, l3AbsentRequests: 6 }), []).feedback.status, 'alert');
  assert.equal(cacheInsightsView(cache({ l3ReportedRequests: 7, l3AbsentRequests: 3 }), []).feedback.status, 'watch');
  assert.equal(cacheInsightsView(cache({ l3ReportedRequests: 9, l3AbsentRequests: 1 }), []).feedback.status, 'ok');
  assert.equal(cacheInsightsView(cache({ l3ReportedRequests: 2, l3AbsentRequests: 2 }), []).feedback.status, 'ok');
});

test('命中率骤降归因优先取近期最近一次变化原因', () => {
  const previous = Array.from({ length: 5 }, () => step(10_000, 8_000));
  const recent = [...Array.from({ length: 4 }, () => step(10_000, 1_000)), step(10_000, 1_000, 'prefix-change')];
  const insight = cacheInsightsView(cache(), [...previous, ...recent]).rateDrop;
  assert.equal(insight.dropped, true);
  assert.equal(insight.previousRate, 80);
  assert.equal(insight.recentRate, 10);
  assert.equal(insight.delta, 70);
  assert.equal(insight.changeReason, 'prefix-change');
  assert.match(insight.causeLabel, /前缀指纹已变/);
  assert.equal(insight.recentSamples, 5);
  assert.equal(insight.previousSamples, 5);
});

test('命中率无骤降或样本不足时不误报', () => {
  const steady = cacheInsightsView(cache(), [
    ...Array.from({ length: 5 }, () => step(1000, 500)),
    ...Array.from({ length: 5 }, () => step(1000, 500)),
  ]).rateDrop;
  assert.equal(steady.dropped, false);
  assert.equal(steady.causeLabel, '走势平稳');
  const sparse = cacheInsightsView(cache(), [step(1000, 0), step(1000, 0), step(1000, 0)]).rateDrop;
  assert.equal(sparse.dropped, false);
  assert.equal(sparse.causeLabel, '样本不足');
});

test('按运行下钻仅保留有缓存字段的运行并按净节省降序', () => {
  const view = cacheL3View(
    cache({ l3RealTokens: 300, l3RealMissTokens: 100, l3ReportedRequests: 8, l3AbsentRequests: 2 }),
    [
      run({ id: 'run-plain', objective: '无缓存字段' }),
      run({ id: 'run-low', cacheNetSaved: 0.0005, cacheGrossSaved: 0.001, cacheWritePremium: 0.0005 }),
      run({ id: 'run-neg', cacheNetSaved: -0.001, cacheGrossSaved: 0.001, cacheWritePremium: 0.002 }),
      run({ id: 'run-top', cacheNetSaved: 0.002, cacheGrossSaved: 0.0025, cacheWritePremium: 0.0005 }),
    ],
    [step(10_000, 9_000)],
  );
  assert.equal(view.realRate, 75);
  assert.deepEqual(
    view.byRun.map((row) => row.runId),
    ['run-top', 'run-low', 'run-neg'],
  );
  assert.equal(view.byRun[0]?.cacheFeedback.reported, 0);
  assert.equal(view.insights.feedback.status, 'ok');
  assert.equal(view.insights.rateDrop.causeLabel, '样本不足');
});
