import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunner } from '../agent';
import { LLMHttpError } from '../provider-health';
import { noteProviderResponseOk, noteProviderRetry, providerRateLimitSnapshot, resetProviderRateLimits } from '../provider-rate-limit';
import type { EventBusLike, KernelLike, LLMChunk, ProviderDef, StepHandle, TraceStepInit } from '../../../kernel/types';

const bus: EventBusLike = {
  on: () => () => {},
  emit: () => {},
  emitAsync: async () => {},
  serial: async () => undefined,
  bail: () => undefined,
  parallel: async () => {},
  waterfall: async () => undefined as never,
  onPhase: () => () => {},
};

function kernel(): KernelLike {
  const config = new Map<string, unknown>([['agent.maxTurns', 1]]);
  return {
    rootDir: process.cwd(),
    paths: { root: process.cwd(), data: process.cwd(), traces: process.cwd(), configFile: '', dbFile: '', cacheFile: '' },
    config: {
      get: <T>(key: string, def?: T): T => (config.has(key) ? (config.get(key) as T) : (def as T)),
    } as unknown as KernelLike['config'],
    trace: {
      startStep: (_init: TraceStepInit): StepHandle => ({ id: 'rate-step', finish: () => {}, fail: () => {}, cancel: () => {} }),
    } as unknown as KernelLike['trace'],
    cache: {
      l1Enabled: false,
      recordPrefixRepeat: () => {},
      recordProviderCacheHit: () => {},
      recordSavedCost: () => {},
    } as unknown as KernelLike['cache'],
    budget: { recordTask: () => {} } as unknown as KernelLike['budget'],
    plugins: { capabilities: (): [] => [] } as unknown as KernelLike['plugins'],
  };
}

beforeEach(() => resetProviderRateLimits());

describe('Provider 限流与退避观测', () => {
  test('429/5xx 累计、退避冷却与成功复位', () => {
    noteProviderRetry('p1', 429, 1200, true, 'rate limited', 1000);
    let snap = providerRateLimitSnapshot(1500)[0];
    assert.equal(snap.rateLimitHits, 1);
    assert.equal(snap.backoffCount, 1);
    assert.equal(snap.currentDelayMs, 1200);
    assert.equal(snap.coolingDown, true);
    assert.equal(snap.retryInMs, 700);

    noteProviderRetry('p1', 503, 2400, true, 'upstream 503', 2000);
    snap = providerRateLimitSnapshot(2100)[0];
    assert.deepEqual([snap.rateLimitHits, snap.serverErrorHits], [1, 1]);
    assert.equal(snap.consecutiveBackoffs, 2);
    assert.equal(snap.lastBackoffMs, 2400);

    noteProviderRetry('p1', 500, 100, false, 'exhausted', 2200);
    snap = providerRateLimitSnapshot(2300)[0];
    assert.equal(snap.serverErrorHits, 2);
    assert.equal(snap.backoffCount, 2, '不会重试的失败不累计退避次数');
    assert.equal(snap.coolingDown, false);
    assert.equal(snap.currentDelayMs, 0);

    assert.equal(noteProviderResponseOk('p1', 3000), true);
    snap = providerRateLimitSnapshot(3100)[0];
    assert.equal(snap.consecutiveBackoffs, 0);
    assert.equal(snap.currentDelayMs, 0);
    assert.equal(snap.rateLimitHits, 1, '历史计数保留');
    assert.equal(snap.lastSuccessAt, 3000);
    assert.equal(noteProviderResponseOk('unknown'), false);
  });

  test('AgentRunner 429 退避重试后成功：记录退避并在成功后清除连续退避，同时保留 429 历史', async () => {
    let calls = 0;
    const provider: ProviderDef = {
      id: 'rate-limit-provider',
      label: '限流测试',
      defaultModel: 'm',
      async *chat(): AsyncIterable<LLMChunk> {
        calls++;
        if (calls === 1) throw new LLMHttpError(429, 'too many requests', 5);
        yield { type: 'delta', text: '恢复成功' };
        yield { type: 'usage', input: 1, output: 1 };
        yield { type: 'done' };
      },
    };
    const events: string[] = [];
    for await (const event of new AgentRunner(kernel(), bus).run({
      runId: 'rate-limit-run',
      provider,
      model: 'm',
      traceId: 'rate-limit',
      messages: [{ role: 'user', content: 'hello' }],
      sandboxRoot: process.cwd(),
    })) {
      events.push(event.type);
    }
    assert.equal(calls, 2, '429 后应自动重试一次');
    assert.ok(events.includes('retry') && events.includes('assistant_done'));
    const snap = providerRateLimitSnapshot();
    assert.equal(snap.length, 1);
    assert.equal(snap[0].providerId, 'rate-limit-provider');
    assert.equal(snap[0].rateLimitHits, 1);
    assert.equal(snap[0].backoffCount, 1);
    assert.equal(snap[0].consecutiveBackoffs, 0, '成功后连续退避归零');
    assert.equal(snap[0].coolingDown, false);
    assert.equal(typeof snap[0].lastSuccessAt, 'number');
  });
});
