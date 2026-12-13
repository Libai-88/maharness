import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MergeLimiter, mergeSnapshotText } from '../store/workspace-snapshot-merge';

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test('merge limiter caps in-flight tasks and drains the queue', async () => {
  const limiter = new MergeLimiter(2);
  const gates: Array<() => void> = [];
  let active = 0;
  let peak = 0;
  const tasks = Array.from({ length: 5 }, () =>
    limiter.run(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => gates.push(resolve));
      active--;
    }),
  );
  await tick();
  assert.equal(limiter.running, 2);
  assert.equal(peak, 2);
  gates[0]?.();
  gates[1]?.();
  await tick();
  assert.equal(limiter.running, 2);
  gates[2]?.();
  gates[3]?.();
  await tick();
  assert.equal(limiter.running, 1);
  gates[4]?.();
  await Promise.all(tasks);
  assert.equal(peak, 2);
  assert.equal(limiter.running, 0);
});

test('merge limiter releases a slot after rejection', async () => {
  const limiter = new MergeLimiter(1);
  await assert.rejects(
    limiter.run(async () => {
      throw new Error('merge failed');
    }),
    /merge failed/,
  );
  assert.equal(limiter.running, 0);
  assert.equal(await limiter.run(async () => 42), 42);
});

test('async merge returns merged bytes for non-overlapping edits', async () => {
  const merged = await mergeSnapshotText(Buffer.from('agent\nb\n'), Buffer.from('orig\nb\n'), Buffer.from('orig\nb\nuser\n'));
  assert.equal(merged?.toString('utf8'), 'agent\nb\nuser\n');
});
