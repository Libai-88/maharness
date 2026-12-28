import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { observeCancellation, recordCancellation, resetCancelObservations, snapshotCancellations } from '../cancel-observability';

describe('跨进程取消观测', () => {
  test('记录确认成功/拒绝、耗时与失败码，环形缓冲截断到 200 条', () => {
    resetCancelObservations();
    const accepted = observeCancellation({ runId: 'r1', tenantId: 'default', resumable: true, startedAt: Date.now() - 12 }, () => ({
      status: 'cancelled',
    }));
    assert.equal(accepted.status, 'cancelled');
    assert.throws(() =>
      observeCancellation({ runId: 'r2', resumable: false, startedAt: Date.now() }, () => {
        throw Object.assign(new Error('not found'), { code: 'RUN_NOT_FOUND' });
      }),
    );
    for (let i = 0; i < 205; i++) {
      recordCancellation({ runId: `bulk-${i}`, resumable: false, outcome: 'accepted', ackMs: i, status: 'cancelling' });
    }
    const snap = snapshotCancellations(10);
    assert.equal(snap.total, 200);
    assert.equal(snap.rejected, 0);
    assert.equal(snap.recent.length, 10);
    assert.equal(snap.recent[0].runId, 'bulk-204');
    assert.ok(snap.p95AckMs >= snap.avgAckMs);
  });

  test('空缓冲时快照为零值而非 NaN', () => {
    resetCancelObservations();
    const snap = snapshotCancellations();
    assert.equal(snap.total, 0);
    assert.equal(snap.avgAckMs, 0);
    assert.equal(snap.p95AckMs, 0);
    assert.deepEqual(snap.recent, []);
  });
});
