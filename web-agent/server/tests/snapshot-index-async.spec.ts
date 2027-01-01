import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { indexWorkspace, type SnapshotIndex, type SnapshotIndexOptions } from '../store/snapshot-index';
import { indexWorkspaceAsync, shutdownSnapshotIndexWorker } from '../store/snapshot-index-async';

function normalize(index: SnapshotIndex) {
  return {
    files: [...index.files.entries()].sort(([a], [b]) => a.localeCompare(b)),
    skipped: [...index.skipped].sort((a, b) => a.path.localeCompare(b.path)),
    truncated: index.truncated,
  };
}

test('快照索引 worker 与同步索引结果逐字节一致，并可在关闭后重新按需启动', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-snapshot-index-'));
  try {
    const workspace = join(root, 'workspace');
    mkdirSync(join(workspace, 'src', 'nested'), { recursive: true });
    for (let i = 0; i < 12; i++) {
      writeFileSync(join(workspace, 'src', `file-${i}.txt`), `content-${i}-${'x'.repeat(i * 7)}`);
    }
    writeFileSync(join(workspace, 'src', 'nested', 'deep.ts'), 'export const answer = 42;\n');
    writeFileSync(join(workspace, 'too-large.bin'), Buffer.alloc(128, 1));
    const options: SnapshotIndexOptions = { projectRoot: workspace, maxFileBytes: 64, maxFiles: 100, maxBytes: 1024 * 1024 };

    const expected = normalize(indexWorkspace(workspace, options));
    const first = normalize(await indexWorkspaceAsync(workspace, options));
    assert.deepEqual(first, expected);
    assert.equal(
      first.files.some(([path]) => path === 'too-large.bin'),
      false,
    );
    assert.ok(first.skipped.some((entry) => entry.path === 'too-large.bin' && entry.reason === 'too-large'));

    const second = normalize(await indexWorkspaceAsync(workspace, options));
    assert.deepEqual(second, expected);

    shutdownSnapshotIndexWorker();
    const restarted = normalize(await indexWorkspaceAsync(workspace, options));
    assert.deepEqual(restarted, expected);
  } finally {
    shutdownSnapshotIndexWorker();
    rmSync(root, { recursive: true, force: true });
  }
});
