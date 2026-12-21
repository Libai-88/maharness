/**
 * kernel/tests/cache-ledger.spec.ts —— L3 账本从磁盘恢复时的数值清洗
 *
 * 磁盘上的 cache.json 可能被手工编辑、被旧版本写坏或部分截断。
 * 恢复必须与运行时同口径：只接受有限非负数字，否则命中率与节省成本
 * 会被负数/NaN/Infinity 污染成无意义的统计。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createCacheCounter, hydrateL3Ledger, serializeL3Ledger } from '../cache-ledger';
import type { ProviderCacheStats } from '../types';

const numericFields = [
  'reportedRequests',
  'absentRequests',
  'inputTokens',
  'readTokens',
  'writeTokens',
  'uncachedTokens',
  'netSavedUsd',
  'writePremiumUsd',
  'actualCostUsd',
  'baselineCostUsd',
] as const;

describe('L3 账本水合', () => {
  it('拒绝负数、NaN 与 Infinity，其余行数据保留', () => {
    const owner = {};
    const counter = createCacheCounter();
    hydrateL3Ledger(owner, counter, {
      byProvider: [
        {
          providerId: 'p',
          modelId: 'm',
          reportedRequests: -10,
          absentRequests: Number.POSITIVE_INFINITY,
          inputTokens: Number.NaN,
          readTokens: -5,
          writeTokens: 1e308 * 10,
          uncachedTokens: 0,
          netSavedUsd: -1e9,
          writePremiumUsd: 0,
          actualCostUsd: 'abc' as unknown as number,
          baselineCostUsd: -3,
        } as unknown as ProviderCacheStats,
      ],
    });
    const row = serializeL3Ledger(owner, counter).byProvider[0];
    assert.ok(row);
    for (const field of numericFields) {
      const value = row[field];
      assert.equal(typeof value, 'number', `${field} 应为数字`);
      assert.ok(Number.isFinite(value), `${field} 应为有限值，实际 ${String(value)}`);
      assert.ok(value >= 0, `${field} 应为非负，实际 ${String(value)}`);
    }
  });

  it('合法的历史账本原样恢复', () => {
    const owner = {};
    const counter = createCacheCounter();
    hydrateL3Ledger(owner, counter, {
      byProvider: [
        {
          providerId: 'magpie',
          modelId: 'group/never-stuck',
          reportedRequests: 12,
          absentRequests: 3,
          inputTokens: 4000,
          readTokens: 3000,
          writeTokens: 500,
          uncachedTokens: 500,
          writeByTtl: { '5m': 4, '1h': 1 },
          netSavedUsd: 0.42,
          writePremiumUsd: 0.05,
          actualCostUsd: 0.6,
          baselineCostUsd: 1.02,
        },
      ],
    });
    const row = serializeL3Ledger(owner, counter).byProvider[0];
    assert.ok(row);
    assert.equal(row.providerId, 'magpie');
    assert.equal(row.reportedRequests, 12);
    assert.equal(row.readTokens, 3000);
    assert.equal(row.writeByTtl?.['5m'], 4);
    assert.equal(row.netSavedUsd, 0.42);
    assert.equal(row.baselineCostUsd, 1.02);
  });

  it('writeByTtl 只保留有限非负数', () => {
    const owner = {};
    const counter = createCacheCounter();
    hydrateL3Ledger(owner, counter, {
      byProvider: [
        {
          providerId: 'p',
          modelId: 'm',
          writeByTtl: { '5m': -2, '1h': 7, other: Number.NaN },
        } as unknown as ProviderCacheStats,
      ],
    });
    const row = serializeL3Ledger(owner, counter).byProvider[0];
    assert.deepEqual(row?.writeByTtl, { '1h': 7 });
  });

  it('缺少线路标识的行被丢弃', () => {
    const owner = {};
    const counter = createCacheCounter();
    hydrateL3Ledger(owner, counter, {
      byProvider: [{ modelId: 'm' }, { providerId: 'p' }, null] as unknown as ProviderCacheStats[],
    });
    assert.deepEqual(serializeL3Ledger(owner, counter).byProvider, []);
  });

  it('计数器同样只接受有限非负数', () => {
    const owner = {};
    const counter = createCacheCounter();
    hydrateL3Ledger(owner, counter, {
      counter: { l3Hits: -5, l3Tokens: Number.NaN, l2Hits: Number.POSITIVE_INFINITY, savedCost: 1.5 },
    });
    assert.equal(counter.l3Hits, 0);
    assert.equal(counter.l3Tokens, 0);
    assert.equal(counter.l2Hits, 0);
    assert.equal(counter.savedCost, 1.5, '合法值应保留');
  });
});
