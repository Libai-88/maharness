import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoTuneSuggestion, predictReuseFromHistory } from '../cache/autotune';
import { buildCachePlan } from '../cache/policy';
import { resolveCacheProfile } from '../cache/profiles';
import type { ProviderCacheStats } from '../../../kernel/cache-types';

function history(overrides: Partial<ProviderCacheStats> = {}): ProviderCacheStats {
  return {
    providerId: 'openai',
    modelId: 'gpt-5.6',
    reportedRequests: 20,
    absentRequests: 0,
    inputTokens: 30_000,
    readTokens: 24_000,
    writeTokens: 3_000,
    uncachedTokens: 3_000,
    netSavedUsd: 0.01,
    writePremiumUsd: 0.001,
    actualCostUsd: 0.002,
    baselineCostUsd: 0.012,
    ...overrides,
  };
}

test('reuse prediction stays undefined without enough samples', () => {
  assert.equal(predictReuseFromHistory(undefined), undefined);
  assert.equal(predictReuseFromHistory(history({ reportedRequests: 4 })), undefined);
  assert.equal(predictReuseFromHistory(history({ inputTokens: 0 })), undefined);
});

test('reuse prediction estimates bounded reuse, idle window, and confidence', () => {
  const high = predictReuseFromHistory(history());
  assert.ok(high);
  assert.equal(high.expectedReuse, 4);
  assert.equal(high.expectedIdleMs, 3_600_000);
  assert.equal(high.confidence, 'high');
  assert.match(high.reason, /80%/);
  const low = predictReuseFromHistory(
    history({ reportedRequests: 6, inputTokens: 10_000, readTokens: 0, writeTokens: 0, uncachedTokens: 10_000 }),
  );
  assert.ok(low);
  assert.equal(low.expectedReuse, 1);
  assert.equal(low.expectedIdleMs, 0);
  assert.equal(low.confidence, 'low');
  const medium = predictReuseFromHistory(
    history({ reportedRequests: 6, inputTokens: 10_000, readTokens: 5000, writeTokens: 0, uncachedTokens: 5000 }),
  );
  assert.ok(medium);
  assert.equal(medium.expectedReuse, 2);
  assert.equal(medium.expectedIdleMs, 600_000);
});

test('auto tune suggestion is advisory only in auto mode and requires explicit opt-in', () => {
  const profile = resolveCacheProfile({ providerId: 'openai', protocol: 'openai', model: 'gpt-5.6' });
  const advisory = autoTuneSuggestion(history(), profile, { policy: 'auto' });
  assert.ok(advisory);
  assert.equal(advisory.shortTtl, '30m');
  assert.equal(advisory.suggestedTtl, '12h');
  assert.equal(advisory.paidWrite, true);
  assert.equal(advisory.requiresOptIn, true);
  assert.equal(advisory.applied, false);
  const optedIn = autoTuneSuggestion(history(), profile, { policy: 'auto', longTtl: true });
  assert.equal(optedIn?.applied, true);
  assert.equal(autoTuneSuggestion(history(), profile, { policy: 'aggressive' }), undefined);
  const weak = autoTuneSuggestion(
    history({ reportedRequests: 5, inputTokens: 10_000, readTokens: 0, writeTokens: 0, uncachedTokens: 10_000 }),
    profile,
    { policy: 'auto', longTtl: true },
  );
  assert.ok(weak);
  assert.equal(weak.suggestedTtl, '30m');
  assert.equal(weak.paidWrite, false);
  assert.equal(weak.requiresOptIn, false);
  assert.equal(weak.applied, false);
});

test('buildCachePlan uses predictions in auto only when longTtl is explicitly enabled', () => {
  const input = {
    providerId: 'openai',
    protocol: 'openai',
    model: 'gpt-5.6',
    sessionKey: 's',
    fingerprint: 'f',
    estimatedRequestTokens: 5000,
  };
  const autoDefault = buildCachePlan({ ...input, policy: { policy: 'auto' }, expectedReuse: 4, expectedIdleMs: 3_600_000 });
  assert.equal(autoDefault.plan.ttl, '30m');
  const autoOptInHigh = buildCachePlan({
    ...input,
    policy: { policy: 'auto', longTtl: true },
    expectedReuse: 4,
    expectedIdleMs: 3_600_000,
  });
  assert.equal(autoOptInHigh.plan.ttl, '12h');
  const autoOptInLow = buildCachePlan({ ...input, policy: { policy: 'auto', longTtl: true }, expectedReuse: 1, expectedIdleMs: 0 });
  assert.equal(autoOptInLow.plan.ttl, '30m');
  const autoOptInNoHistory = buildCachePlan({ ...input, policy: { policy: 'auto', longTtl: true } });
  assert.equal(autoOptInNoHistory.plan.ttl, '30m');
  const aggressiveOptIn = buildCachePlan({ ...input, policy: { policy: 'aggressive', longTtl: true } });
  assert.equal(aggressiveOptIn.plan.ttl, '12h');
  const economy = buildCachePlan({ ...input, policy: { policy: 'economy', longTtl: true }, expectedReuse: 4, expectedIdleMs: 3_600_000 });
  assert.equal(economy.plan.ttl, '30m');
});
