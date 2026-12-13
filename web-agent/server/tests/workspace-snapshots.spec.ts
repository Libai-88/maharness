import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { SnapshotConflictError, WorkspaceSnapshots, changeStillCurrent } from '../store/workspace-snapshots';
import { SnapshotLayout } from '../store/workspace-snapshot-types';
import type { MergeBufferCache } from '../store/workspace-snapshot-cache';
import type { SnapshotIndex } from '../store/snapshot-index';
import type { RewindChange, RewindPlan } from '../store/workspace-snapshot-types';

const GIT_AVAILABLE = spawnSync('git', ['--version'], { windowsHide: true }).status === 0;

function fixture(): { root: string; workspace: string; manager: WorkspaceSnapshots; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'maharness-snap-'));
  const workspace = join(root, 'workspace');
  const data = join(root, 'data');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(workspace, 'a.txt'), 'a0');
  mkdirSync(join(workspace, 'src'), { recursive: true });
  writeFileSync(join(workspace, 'src', 'b.txt'), 'b0');
  const manager = new WorkspaceSnapshots({
    dataDir: data,
    projectRoot: workspace,
    maxFileBytes: 1024,
    maxFiles: 100,
    maxRunBytes: 1024 * 1024,
  });
  return { root, workspace, manager, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('rewind change revalidation rejects file drift', () => {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  assert.equal(changeStillCurrent({ path: 'a', action: 'restore', currentHash: hash('a') }, Buffer.from('a')), true);
  assert.equal(changeStillCurrent({ path: 'a', action: 'restore', currentHash: hash('a') }, Buffer.from('b')), false);
  assert.equal(changeStillCurrent({ path: 'a', action: 'restore' }, undefined), true);
  assert.equal(changeStillCurrent({ path: 'a', action: 'restore' }, Buffer.from('new')), false);
});

test('snapshot blob read rejects corrupt bytes and write repairs them', () => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-snap-'));
  try {
    const layout = new SnapshotLayout({ dataDir: join(root, 'data') });
    const data = Buffer.from('blob-payload');
    const hash = createHash('sha256').update(data).digest('hex');
    assert.equal(layout.writeBlob('run-blob', hash, data), data.length);
    assert.deepEqual(layout.readBlob('run-blob', hash), data);
    writeFileSync(layout.blobPath('run-blob', hash), 'tampered');
    assert.equal(layout.readBlob('run-blob', hash), undefined);
    assert.equal(layout.writeBlob('run-blob', hash, data), data.length);
    assert.deepEqual(layout.readBlob('run-blob', hash), data);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('snapshot rewind falls back to an earlier start manifest when a blob is missing', { skip: !GIT_AVAILABLE }, async () => {
  const f = fixture();
  try {
    const base = 'one\nbase\nthree\nfour\n';
    const agent = 'one\nagent\nthree\nfour\n';
    writeFileSync(join(f.workspace, 'a.txt'), base);

    await f.manager.beginTurn('run-merge-fallback', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), agent);
    await f.manager.endTurn('run-merge-fallback', 0, f.workspace);

    await f.manager.beginTurn('run-merge-fallback', 1, f.workspace);
    await f.manager.endTurn('run-merge-fallback', 1, f.workspace);
    rmSync(join(f.root, 'data', 'workspace-snapshots', 'run-merge-fallback', 'blobs'), { recursive: true, force: true });

    writeFileSync(join(f.workspace, 'a.txt'), `${agent}user\n`);
    const plan = await f.manager.plan('run-merge-fallback', 0, f.workspace);
    assert.equal(plan.conflicts.length, 0);
    assert.deepEqual(
      plan.changes.filter((change) => change.path === 'a.txt').map((change) => change.mode),
      ['merge'],
    );

    const result = await f.manager.apply('run-merge-fallback', 0, f.workspace);
    assert.equal(result.merged, 1);
    assert.equal(readFileSync(join(f.workspace, 'a.txt'), 'utf8'), 'one\nbase\nthree\nfour\nuser\n');
  } finally {
    f.cleanup();
  }
});

test('snapshot rewind preserves a case-only Windows rename', { skip: process.platform !== 'win32' }, async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.workspace, 'Foo.txt'), 'hello');
    await f.manager.beginTurn('run-case', 0, f.workspace);
    renameSync(join(f.workspace, 'Foo.txt'), join(f.workspace, 'foo.txt'));
    await f.manager.endTurn('run-case', 0, f.workspace);

    const plan = await f.manager.plan('run-case', 0, f.workspace);
    assert.equal(plan.conflicts.length, 0);
    assert.deepEqual(
      plan.changes.map((change) => [change.path, change.action]),
      [['Foo.txt', 'restore']],
    );
    await f.manager.apply('run-case', 0, f.workspace);
    assert.equal(readFileSync(join(f.workspace, 'Foo.txt'), 'utf8'), 'hello');
    assert.equal(readdirSync(f.workspace).includes('Foo.txt'), true);
    assert.equal(readdirSync(f.workspace).includes('foo.txt'), false);
  } finally {
    f.cleanup();
  }
});

test('snapshot rewind restores modified, created and deleted files', async () => {
  const f = fixture();
  try {
    await f.manager.beginTurn('run-1', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'a1');
    writeFileSync(join(f.workspace, 'new.txt'), 'new');
    await f.manager.endTurn('run-1', 0, f.workspace);

    await f.manager.beginTurn('run-1', 1, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'a2');
    rmSync(join(f.workspace, 'src', 'b.txt'));
    writeFileSync(join(f.workspace, 'later.txt'), 'later');
    await f.manager.endTurn('run-1', 1, f.workspace);

    const plan = await f.manager.plan('run-1', 1, f.workspace);
    assert.equal(plan.conflicts.length, 0);
    assert.equal(
      plan.changes.some((change) => change.path === 'a.txt' && change.action === 'restore'),
      true,
    );
    assert.equal(
      plan.changes.some((change) => change.path === 'later.txt' && change.action === 'delete'),
      true,
    );
    const result = await f.manager.apply('run-1', 1, f.workspace);
    assert.equal(result.restored, 2);
    assert.equal(result.deleted, 1);
    assert.equal(readFileSync(join(f.workspace, 'a.txt'), 'utf8'), 'a1');
    assert.equal(readFileSync(join(f.workspace, 'src', 'b.txt'), 'utf8'), 'b0');
    assert.equal(existsSync(join(f.workspace, 'later.txt')), false);
  } finally {
    f.cleanup();
  }
});

test('snapshot config clamps merge concurrency', () => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-snap-'));
  try {
    assert.equal(new SnapshotLayout({ dataDir: join(root, 'data'), maxMergeConcurrency: 0 }).config.maxMergeConcurrency, 1);
    assert.equal(new SnapshotLayout({ dataDir: join(root, 'data'), maxMergeConcurrency: 99 }).config.maxMergeConcurrency, 8);
    assert.equal(new SnapshotLayout({ dataDir: join(root, 'data'), maxMergeConcurrency: Number.NaN }).config.maxMergeConcurrency, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('snapshot rewind merges multiple files concurrently', { skip: !GIT_AVAILABLE }, async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.workspace, 'a.txt'), 'one\ntwo\nthree\n');
    writeFileSync(join(f.workspace, 'src', 'b.txt'), 'one\ntwo\nthree\n');
    writeFileSync(join(f.workspace, 'c.txt'), 'one\ntwo\nthree\n');
    await f.manager.beginTurn('run-multi-merge', 0, f.workspace);
    for (const path of ['a.txt', 'src/b.txt', 'c.txt']) writeFileSync(join(f.workspace, ...path.split('/')), 'agent-one\ntwo\nthree\n');
    await f.manager.endTurn('run-multi-merge', 0, f.workspace);
    for (const path of ['a.txt', 'src/b.txt', 'c.txt'])
      writeFileSync(join(f.workspace, ...path.split('/')), 'agent-one\ntwo\nuser-three\n');

    const plan = await f.manager.plan('run-multi-merge', 0, f.workspace);
    assert.equal(plan.conflicts.length, 0);
    assert.deepEqual(
      plan.changes.filter((change) => change.mode === 'merge').map((change) => change.path),
      ['a.txt', 'c.txt', 'src/b.txt'],
    );
    const result = await f.manager.apply('run-multi-merge', 0, f.workspace);
    assert.equal(result.merged, 3);
    for (const path of ['a.txt', 'src/b.txt', 'c.txt'])
      assert.equal(readFileSync(join(f.workspace, ...path.split('/')), 'utf8'), 'one\ntwo\nuser-three\n');
  } finally {
    f.cleanup();
  }
});

test('snapshot rewind cleans staged temps when staging fails midway', async () => {
  const f = fixture();
  try {
    for (const name of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(f.workspace, name), 'one\ntwo\nthree\n');
    await f.manager.beginTurn('run-stage-fail', 0, f.workspace);
    for (const name of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(f.workspace, name), 'agent-one\ntwo\nthree\n');
    await f.manager.endTurn('run-stage-fail', 0, f.workspace);
    for (const name of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(f.workspace, name), 'agent-one\ntwo\nuser-three\n');

    const internals = f.manager as unknown as { stageChange: (...args: unknown[]) => Promise<unknown> };
    const original = internals.stageChange.bind(f.manager);
    let calls = 0;
    internals.stageChange = async (...args: unknown[]) => {
      calls++;
      if (calls === 2) throw new Error('stage boom');
      return original(...args);
    };
    await assert.rejects(() => f.manager.apply('run-stage-fail', 0, f.workspace), /stage boom/);
    assert.equal(calls, 3);
    for (const name of ['a.txt', 'b.txt', 'c.txt'])
      assert.equal(readFileSync(join(f.workspace, name), 'utf8'), 'agent-one\ntwo\nuser-three\n');
    assert.deepEqual(
      readdirSync(f.workspace).filter((name) => name.endsWith('.rewind.tmp')),
      [],
    );
  } finally {
    f.cleanup();
  }
});

test('snapshot plan fails for missing or disabled runs', async () => {
  const f = fixture();
  try {
    const missing = await f.manager.plan('run-missing', 0, f.workspace);
    assert.equal(missing.complete, false);
    assert.equal(missing.conflicts[0]?.reason, 'missing-snapshot');
    await assert.rejects(f.manager.apply('run-missing', 0, f.workspace), SnapshotConflictError);

    const layout = (f.manager as unknown as { layout: SnapshotLayout }).layout;
    layout.disable('run-disabled', f.workspace, 'test-disabled');
    const disabled = await f.manager.plan('run-disabled', 0, f.workspace);
    assert.equal(disabled.complete, false);
    assert.equal(disabled.conflicts[0]?.reason, 'missing-snapshot');
  } finally {
    f.cleanup();
  }
});

test('snapshot apply reuses plan merge bytes while staging', { skip: !GIT_AVAILABLE }, async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.workspace, 'a.txt'), 'one\ntwo\nthree\n');
    await f.manager.beginTurn('run-stage-cache', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'agent-one\ntwo\nthree\n');
    await f.manager.endTurn('run-stage-cache', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'agent-one\ntwo\nuser-three\n');

    type StageMerge = (
      runId: string,
      turn: number,
      change: RewindChange,
      plan: RewindPlan,
      current: Buffer,
      temp: string,
      cache: MergeBufferCache,
    ) => Promise<void>;
    const internals = f.manager as unknown as { stageMerge: StageMerge };
    const original = internals.stageMerge.bind(f.manager);
    let hits = 0;
    internals.stageMerge = async (...args) => {
      if (args[6].get(args[2])) hits++;
      return original(...args);
    };
    const result = await f.manager.apply('run-stage-cache', 0, f.workspace);
    assert.equal(result.merged, 1);
    assert.equal(hits, 1);
    assert.equal(readFileSync(join(f.workspace, 'a.txt'), 'utf8'), 'one\ntwo\nuser-three\n');
  } finally {
    f.cleanup();
  }
});

test('snapshot staging stops scheduling after the first failure', async () => {
  const f = fixture();
  try {
    for (let index = 0; index < 20; index++) writeFileSync(join(f.workspace, `f${index}.txt`), 'base');
    await f.manager.beginTurn('run-stage-fast-fail', 0, f.workspace);
    for (let index = 0; index < 20; index++) writeFileSync(join(f.workspace, `f${index}.txt`), 'agent');
    await f.manager.endTurn('run-stage-fast-fail', 0, f.workspace);

    const internals = f.manager as unknown as { stageChange: (...args: unknown[]) => Promise<unknown> };
    let calls = 0;
    internals.stageChange = async () => {
      calls++;
      throw new Error('stage boom');
    };
    await assert.rejects(() => f.manager.apply('run-stage-fast-fail', 0, f.workspace), /stage boom/);
    assert.ok(calls > 0 && calls <= 4, `staging calls=${calls}`);
    assert.ok(calls < 20, `staging calls=${calls}`);
  } finally {
    f.cleanup();
  }
});

test('snapshot apply consumes a matching dry-run plan cache', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.workspace, 'a.txt'), 'base');
    await f.manager.beginTurn('run-plan-cache', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'agent');
    await f.manager.endTurn('run-plan-cache', 0, f.workspace);

    type PlanSync = (
      runId: string,
      turn: number,
      workspace: string,
      current?: SnapshotIndex,
      sink?: (change: RewindChange, data: Buffer) => void,
    ) => Promise<RewindPlan>;
    const internals = f.manager as unknown as { planSync: PlanSync };
    const original = internals.planSync.bind(f.manager);
    let calls = 0;
    internals.planSync = async (...args) => {
      calls++;
      return original(...args);
    };

    await f.manager.plan('run-plan-cache', 0, f.workspace);
    assert.equal(calls, 1);
    const result = await f.manager.apply('run-plan-cache', 0, f.workspace);
    assert.equal(calls, 1);
    assert.equal(result.restored, 1);
    assert.equal(readFileSync(join(f.workspace, 'a.txt'), 'utf8'), 'base');
  } finally {
    f.cleanup();
  }
});

test('snapshot apply replans when the dry-run workspace fingerprint changes', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.workspace, 'a.txt'), 'base');
    await f.manager.beginTurn('run-plan-stale', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'agent');
    await f.manager.endTurn('run-plan-stale', 0, f.workspace);

    type PlanSync = (
      runId: string,
      turn: number,
      workspace: string,
      current?: SnapshotIndex,
      sink?: (change: RewindChange, data: Buffer) => void,
    ) => Promise<RewindPlan>;
    const internals = f.manager as unknown as { planSync: PlanSync };
    const original = internals.planSync.bind(f.manager);
    let calls = 0;
    internals.planSync = async (...args) => {
      calls++;
      return original(...args);
    };

    await f.manager.plan('run-plan-stale', 0, f.workspace);
    writeFileSync(join(f.workspace, 'extra.txt'), 'user-file');
    const result = await f.manager.apply('run-plan-stale', 0, f.workspace);
    assert.equal(calls, 2);
    assert.equal(result.restored, 1);
    assert.equal(readFileSync(join(f.workspace, 'a.txt'), 'utf8'), 'base');
    assert.equal(readFileSync(join(f.workspace, 'extra.txt'), 'utf8'), 'user-file');
  } finally {
    f.cleanup();
  }
});

test('snapshot rewind refuses overlapping user edits after the agent turn', async () => {
  const f = fixture();
  try {
    await f.manager.beginTurn('run-2', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'agent');
    await f.manager.endTurn('run-2', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'user-edit');

    const plan = await f.manager.plan('run-2', 0, f.workspace);
    assert.equal(
      plan.conflicts.some((conflict) => conflict.path === 'a.txt' && conflict.reason === 'merge-conflict'),
      true,
    );
    await assert.rejects(() => f.manager.apply('run-2', 0, f.workspace), SnapshotConflictError);
    assert.equal(readFileSync(join(f.workspace, 'a.txt'), 'utf8'), 'user-edit');
  } finally {
    f.cleanup();
  }
});

test('snapshot rewind merges non-overlapping user edits line by line', { skip: !GIT_AVAILABLE }, async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.workspace, 'a.txt'), 'one\ntwo\nthree\n');
    await f.manager.beginTurn('run-merge', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'agent-one\ntwo\nthree\n');
    await f.manager.endTurn('run-merge', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'agent-one\ntwo\nuser-three\n');

    const plan = await f.manager.plan('run-merge', 0, f.workspace);
    assert.equal(plan.conflicts.length, 0);
    assert.equal(plan.changes[0]?.mode, 'merge');
    const result = await f.manager.apply('run-merge', 0, f.workspace);
    assert.equal(result.merged, 1);
    assert.equal(readFileSync(join(f.workspace, 'a.txt'), 'utf8'), 'one\ntwo\nuser-three\n');
  } finally {
    f.cleanup();
  }
});

test('snapshot rewind can move backward again after a successful rewind', async () => {
  const f = fixture();
  try {
    await f.manager.beginTurn('run-3', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'a1');
    await f.manager.endTurn('run-3', 0, f.workspace);

    await f.manager.beginTurn('run-3', 1, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'a2');
    await f.manager.endTurn('run-3', 1, f.workspace);

    await f.manager.apply('run-3', 1, f.workspace);
    assert.equal(readFileSync(join(f.workspace, 'a.txt'), 'utf8'), 'a1');

    const result = await f.manager.apply('run-3', 0, f.workspace);
    assert.equal(result.restored, 1);
    assert.equal(readFileSync(join(f.workspace, 'a.txt'), 'utf8'), 'a0');
  } finally {
    f.cleanup();
  }
});

test('snapshot index excludes large files and node_modules', async () => {
  const f = fixture();
  try {
    mkdirSync(join(f.workspace, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(f.workspace, 'node_modules', 'pkg', 'index.js'), 'ignored');
    writeFileSync(join(f.workspace, 'large.bin'), 'x'.repeat(2048));
    await f.manager.beginTurn('run-4', 0, f.workspace);
    const list = await f.manager.list('run-4');
    assert.equal(list.turns.length, 1);
    assert.equal(list.turns[0]?.files, 2);
    assert.equal(list.turns[0]?.restorable, false);
  } finally {
    f.cleanup();
  }
});

test('snapshot list reuses the end manifest changed-file count', async () => {
  const f = fixture();
  try {
    await f.manager.beginTurn('run-count', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'a1');
    await f.manager.endTurn('run-count', 0, f.workspace);

    const endFile = join(f.root, 'data', 'workspace-snapshots', 'run-count', 'turn-0000', 'end.json');
    const end = JSON.parse(readFileSync(endFile, 'utf8')) as { changedFiles?: number };
    assert.equal(end.changedFiles, 1);
    assert.equal((await f.manager.list('run-count')).turns[0]?.changedFiles, 1);

    delete end.changedFiles;
    writeFileSync(endFile, JSON.stringify(end));
    assert.equal((await f.manager.list('run-count')).turns[0]?.changedFiles, 1);
  } finally {
    f.cleanup();
  }
});

test('snapshot index excludes sensitive, protected and symlink paths', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.workspace, '.env'), 'SECRET=1');
    mkdirSync(join(f.workspace, 'kernel'), { recursive: true });
    writeFileSync(join(f.workspace, 'kernel', 'core.ts'), 'protected');
    const outside = join(f.root, 'outside.txt');
    writeFileSync(outside, 'outside');
    try {
      symlinkSync(outside, join(f.workspace, 'outside-link.txt'));
    } catch {
      // Windows 无符号链接权限时跳过该部分；其余排除仍应生效。
    }
    await f.manager.beginTurn('run-6', 0, f.workspace);
    const list = await f.manager.list('run-6');
    assert.equal(list.turns[0]?.files, 2);
  } finally {
    f.cleanup();
  }
});

test('snapshot prune removes expired run directories', async () => {
  const f = fixture();
  try {
    await f.manager.beginTurn('run-7', 0, f.workspace);
    const snapshotDir = join(f.root, 'data', 'workspace-snapshots', 'run-7');
    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    utimesSync(snapshotDir, old, old);
    assert.equal(f.manager.pruneOlderThan(7 * 24 * 60 * 60 * 1000), 1);
    assert.equal(existsSync(snapshotDir), false);
  } finally {
    f.cleanup();
  }
});

test('snapshot transient failures do not permanently disable a run', async () => {
  const f = fixture();
  try {
    const runDir = join(f.root, 'data', 'workspace-snapshots', 'run-transient');
    mkdirSync(join(f.root, 'data', 'workspace-snapshots'), { recursive: true });
    writeFileSync(runDir, 'blocked');
    await assert.doesNotReject(() => f.manager.beginTurn('run-transient', 0, f.workspace));
    rmSync(runDir, { force: true });
    await f.manager.beginTurn('run-transient', 0, f.workspace);
    const list = await f.manager.list('run-transient');
    assert.equal(list.enabled, true);
    assert.equal(list.turns.length, 1);
  } finally {
    f.cleanup();
  }
});

test('snapshot list exposes the last transient error', async () => {
  const f = fixture();
  try {
    const runDir = join(f.root, 'data', 'workspace-snapshots', 'run-last-error');
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify({ schemaVersion: 1, workspace: f.workspace, files: 0, bytes: 0, lastError: 'temporary IO', lastErrorAt: 42 }),
    );
    const list = await f.manager.list('run-last-error');
    assert.equal(list.enabled, true);
    assert.equal(list.lastError, 'temporary IO');
    assert.equal(list.lastErrorAt, 42);
  } finally {
    f.cleanup();
  }
});

test('snapshot retention prunes the oldest complete turns', async () => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-snap-'));
  const workspace = join(root, 'workspace');
  const data = join(root, 'data');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(workspace, 'a.txt'), 'a');
  const manager = new WorkspaceSnapshots({ dataDir: data, projectRoot: workspace, maxTurns: 3 });
  try {
    for (let turn = 0; turn < 4; turn++) {
      await manager.beginTurn('run-retain', turn, workspace);
      await manager.endTurn('run-retain', turn, workspace);
    }
    const list = await manager.list('run-retain');
    assert.deepEqual(
      list.turns.map((turn) => turn.turn),
      [1, 2, 3],
    );
    assert.equal(existsSync(join(data, 'workspace-snapshots', 'run-retain', 'turn-0000')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('snapshot retention also garbage-collects unreferenced blobs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-snap-'));
  const workspace = join(root, 'workspace');
  const data = join(root, 'data');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(workspace, 'a.txt'), 'a0');
  const manager = new WorkspaceSnapshots({ dataDir: data, projectRoot: workspace, maxTurns: 2 });
  try {
    for (let turn = 0; turn < 4; turn++) {
      await manager.beginTurn('run-gc', turn, workspace);
      writeFileSync(join(workspace, 'a.txt'), `a${turn + 1}`);
      await manager.endTurn('run-gc', turn, workspace);
    }
    const blobs = join(data, 'workspace-snapshots', 'run-gc', 'blobs');
    assert.equal(existsSync(join(blobs, createHash('sha256').update('a1').digest('hex'))), false);
    assert.equal(existsSync(join(blobs, createHash('sha256').update('a3').digest('hex'))), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('snapshot begin skips full blob gc when no turn was pruned', async () => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-snap-'));
  const workspace = join(root, 'workspace');
  const data = join(root, 'data');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(workspace, 'a.txt'), 'a0');
  const manager = new WorkspaceSnapshots({ dataDir: data, projectRoot: workspace, maxTurns: 10 });
  try {
    await manager.beginTurn('run-gc-skip', 0, workspace);
    writeFileSync(join(workspace, 'a.txt'), 'a1');
    await manager.endTurn('run-gc-skip', 0, workspace);
    const blobs = join(data, 'workspace-snapshots', 'run-gc-skip', 'blobs');
    writeFileSync(join(blobs, 'orphan.tmp'), 'temp');
    const layout = (manager as unknown as { layout: SnapshotLayout }).layout;
    const original = layout.gcBlobs.bind(layout);
    let gcCalls = 0;
    layout.gcBlobs = (runId: string) => {
      gcCalls++;
      return original(runId);
    };

    await manager.beginTurn('run-gc-skip', 1, workspace);
    assert.equal(gcCalls, 0);
    assert.equal(existsSync(join(blobs, 'orphan.tmp')), false);
    assert.equal(existsSync(join(blobs, createHash('sha256').update('a1').digest('hex'))), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('snapshot blob budget stops new blobs without disabling rewind', async () => {
  const root = mkdtempSync(join(tmpdir(), 'maharness-snap-'));
  const workspace = join(root, 'workspace');
  const data = join(root, 'data');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(workspace, 'a.txt'), 'a0');
  const manager = new WorkspaceSnapshots({
    dataDir: data,
    projectRoot: workspace,
    maxFileBytes: 2048,
    maxBlobBytes: 1024,
  });
  try {
    await manager.beginTurn('run-budget', 0, workspace);
    writeFileSync(join(workspace, 'a.txt'), 'x'.repeat(600));
    await manager.endTurn('run-budget', 0, workspace);
    await manager.beginTurn('run-budget', 1, workspace);
    writeFileSync(join(workspace, 'a.txt'), 'y'.repeat(700));
    await manager.endTurn('run-budget', 1, workspace);

    const blobs = join(data, 'workspace-snapshots', 'run-budget', 'blobs');
    assert.equal(readdirSync(blobs).length, 1);
    assert.equal(existsSync(join(blobs, createHash('sha256').update('y'.repeat(700)).digest('hex'))), false);
    const list = await manager.list('run-budget');
    assert.equal(list.enabled, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('snapshot retention removes stale incomplete turns', async () => {
  const f = fixture();
  try {
    await f.manager.beginTurn('run-incomplete-retain', 0, f.workspace);
    await f.manager.beginTurn('run-incomplete-retain', 1, f.workspace);
    await f.manager.endTurn('run-incomplete-retain', 1, f.workspace);
    const turnsDir = join(f.root, 'data', 'workspace-snapshots', 'run-incomplete-retain');
    assert.equal(existsSync(join(turnsDir, 'turn-0000')), true);
    await f.manager.beginTurn('run-incomplete-retain', 2, f.workspace);
    assert.equal(existsSync(join(turnsDir, 'turn-0000')), false);
  } finally {
    f.cleanup();
  }
});

test('snapshot retention counts only complete turns', async () => {
  const f = fixture();
  try {
    const manager = new WorkspaceSnapshots({
      dataDir: join(f.root, 'data'),
      projectRoot: f.workspace,
      maxTurns: 3,
    });
    await manager.beginTurn('run-complete-count', 0, f.workspace);
    await manager.endTurn('run-complete-count', 0, f.workspace);
    await manager.beginTurn('run-complete-count', 1, f.workspace);
    await manager.beginTurn('run-complete-count', 2, f.workspace);
    await manager.endTurn('run-complete-count', 2, f.workspace);
    await manager.beginTurn('run-complete-count', 3, f.workspace);
    const turnsDir = join(f.root, 'data', 'workspace-snapshots', 'run-complete-count');
    assert.equal(existsSync(join(turnsDir, 'turn-0000')), true);
    assert.equal(existsSync(join(turnsDir, 'turn-0001')), false);
    assert.equal(existsSync(join(turnsDir, 'turn-0002')), true);
  } finally {
    f.cleanup();
  }
});

test('snapshot rewind refuses drift between turns even if the final bytes look agent-owned', async () => {
  const f = fixture();
  try {
    await f.manager.beginTurn('run-8', 0, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'a1');
    await f.manager.endTurn('run-8', 0, f.workspace);

    writeFileSync(join(f.workspace, 'a.txt'), 'user-between-turns');
    await f.manager.beginTurn('run-8', 1, f.workspace);
    writeFileSync(join(f.workspace, 'a.txt'), 'a2');
    await f.manager.endTurn('run-8', 1, f.workspace);

    const plan = await f.manager.plan('run-8', 0, f.workspace);
    assert.equal(
      plan.conflicts.some((conflict) => conflict.path === 'a.txt' && conflict.reason === 'manual-drift'),
      true,
    );
  } finally {
    f.cleanup();
  }
});

test('incomplete turn is not restorable', async () => {
  const f = fixture();
  try {
    await f.manager.beginTurn('run-5', 0, f.workspace);
    const list = await f.manager.list('run-5');
    assert.equal(list.turns[0]?.restorable, false);
    assert.equal(list.turns[0]?.reason, '本轮尚未结束，不能回滚');
  } finally {
    f.cleanup();
  }
});
