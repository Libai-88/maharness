import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { dedupeReferences, OFFLINE_SAMPLE_REFERENCES, referenceKey, verifyOfflineCorpus } from '../offline-corpus';

describe('学术检索离线样本与来源去重', () => {
  test('DOI 大小写变体与标题年份重复均被归并，来源域名统计正确', () => {
    const report = verifyOfflineCorpus(OFFLINE_SAMPLE_REFERENCES, ['10.1000/ABC.1', '10.1000/def.2']);
    assert.equal(report.ok, true);
    assert.equal(report.unique.length, 3);
    assert.equal(report.duplicateCount, 1);
    assert.deepEqual(report.missingDois, []);
    assert.equal(report.sources['api.crossref.org'], 1);
    assert.equal(report.sources['api.openalex.org'], 2);
  });

  test('缺少期望 DOI 时明确报告 missing，URL 去重忽略 utm 与尾斜杠', () => {
    const report = verifyOfflineCorpus(OFFLINE_SAMPLE_REFERENCES, ['10.1000/missing.9']);
    assert.equal(report.ok, false);
    assert.deepEqual(report.missingDois, ['10.1000/missing.9']);
    const a = {
      title: 'X',
      source: 'offline',
      retrievedAt: 't',
      verification: 'not_checked' as const,
      url: 'https://Example.org/path/?utm_source=x',
    };
    const b = { ...a, url: 'https://example.org/path' };
    assert.equal(referenceKey(a), referenceKey(b));
    assert.equal(dedupeReferences([a, b]).duplicateCount, 1);
  });
});
