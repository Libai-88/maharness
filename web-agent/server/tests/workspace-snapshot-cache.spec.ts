import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MergeBufferCache, RewindPlanCache, rewindPlanKey, snapshotFingerprint } from '../store/workspace-snapshot-cache';
import type { SnapshotIndex } from '../store/snapshot-index';
import type { RewindChange, RewindPlan } from '../store/workspace-snapshot-types';

function plan(): RewindPlan {
  return { runId: 'run', turn: 0, baselineTurn: 0, changes: [], conflicts: [], skipped: [], complete: true };
}

function index(hash = 'a'): SnapshotIndex {
  return {
    files: new Map([['a.txt', { path: 'a.txt', size: 1, hash, mtimeMs: 0 }]]),
    skipped: [],
    truncated: false,
  };
}

test('merge buffer cache bounds total bytes and evicts the oldest entry', () => {
  const cache = new MergeBufferCache(10);
  const first: RewindChange = { path: 'a.txt', action: 'restore' };
  const second: RewindChange = { path: 'b.txt', action: 'restore' };
  cache.remember(first, Buffer.alloc(6));
  cache.remember(second, Buffer.alloc(6));
  assert.equal(cache.get(first), undefined);
  assert.equal(cache.get(second)?.length, 6);
  assert.equal(cache.size, 6);
  cache.remember(first, Buffer.alloc(11));
  assert.equal(cache.get(first), undefined);
});

test('plan cache is one-shot and rejects a mismatched fingerprint', () => {
  const cache = new RewindPlanCache(60_000, 4, 1024);
  const key = rewindPlanKey('run', 0, 'C:\\workspace');
  const first = plan();
  cache.set(key, first, snapshotFingerprint(index()), new MergeBufferCache());
  assert.equal(cache.take(key, 'stale'), undefined);
  assert.equal(cache.take(key, snapshotFingerprint(index())), undefined);

  cache.set(key, first, snapshotFingerprint(index()), new MergeBufferCache());
  const hit = cache.take(key, snapshotFingerprint(index()));
  assert.equal(hit?.plan, first);
});

test('plan cache skips conflicts, expired entries and oversized merge buffers', () => {
  const key = rewindPlanKey('run', 0, 'C:\\workspace');
  const fingerprint = snapshotFingerprint(index());
  const conflicted = { ...plan(), conflicts: [{ path: 'a.txt', reason: 'manual-change' as const }] };
  const cache = new RewindPlanCache(60_000, 4, 1024);
  cache.set(key, conflicted, fingerprint, new MergeBufferCache());
  assert.equal(cache.take(key, fingerprint), undefined);

  const expired = new RewindPlanCache(-1, 4, 1024);
  expired.set(key, plan(), fingerprint, new MergeBufferCache());
  assert.equal(expired.take(key, fingerprint), undefined);

  const oversized = new RewindPlanCache(60_000, 4, 1);
  const merged = new MergeBufferCache();
  merged.remember({ path: 'a.txt', action: 'restore' }, Buffer.alloc(2));
  oversized.set(key, plan(), fingerprint, merged);
  assert.equal(oversized.take(key, fingerprint), undefined);
});

test('snapshot fingerprint changes with file content and truncation state', () => {
  const base = snapshotFingerprint(index());
  assert.notEqual(base, snapshotFingerprint(index('b')));
  assert.notEqual(base, snapshotFingerprint({ ...index(), truncated: true }));
  assert.notEqual(base, snapshotFingerprint({ ...index(), skipped: [{ path: 'x', reason: 'too-large' }] }));
});
