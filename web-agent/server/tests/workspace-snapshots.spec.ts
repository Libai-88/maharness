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
import { SnapshotConflictError, WorkspaceSnapshots } from '../store/workspace-snapshots';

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
    await f.manager.apply('run-merge', 0, f.workspace);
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
