import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { indexWorkspace, type SnapshotIndex, type SnapshotIndexOptions } from '../store/snapshot-index';
import { indexWorkspaceNative, nativeIndexAvailable } from '../store/snapshot-index-native';

function normalize(index: SnapshotIndex) {
  return {
    files: [...index.files.entries()].sort(([a], [b]) => a.localeCompare(b)),
    skipped: [...index.skipped].sort((a, b) => a.path.localeCompare(b.path)),
    truncated: index.truncated,
  };
}

test('Rust 原生快照索引与 TS 索引逐文件一致，且敏感/超大文件淘汰规则不变', {
  skip: !nativeIndexAvailable() && '需要 Windows 与 maharness-native.exe',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-native-index-'));
  try {
    const workspace = join(root, 'workspace');
    mkdirSync(join(workspace, 'src', 'nested'), { recursive: true });
    mkdirSync(join(workspace, 'data'), { recursive: true });
    writeFileSync(join(workspace, 'src', 'a.txt'), 'alpha');
    writeFileSync(join(workspace, 'src', 'nested', 'b.ts'), 'export const b = 2;\n');
    writeFileSync(join(workspace, '.env'), 'SECRET=1');
    writeFileSync(join(workspace, 'data', 'secret.txt'), 'secret');
    writeFileSync(join(workspace, 'too-large.bin'), Buffer.alloc(128, 1));
    const options: SnapshotIndexOptions = {
      projectRoot: workspace,
      maxFileBytes: 64,
      maxFiles: 100,
      maxBytes: 1024 * 1024,
    };
    const expected = normalize(indexWorkspace(workspace, options));
    const actual = indexWorkspaceNative(workspace, options);
    assert.ok(actual);
    assert.deepEqual(normalize(actual), expected);
    assert.equal(actual.files.has('.env'), false);
    assert.equal(actual.files.has('data/secret.txt'), false);
    assert.ok(actual.skipped.some((entry) => entry.path === '.env' && entry.reason === 'sensitive'));
    assert.ok(actual.skipped.some((entry) => entry.path === 'data/secret.txt' && entry.reason === 'sensitive'));
    assert.ok(actual.skipped.some((entry) => entry.path === 'too-large.bin' && entry.reason === 'too-large'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('MAHARNESS_DISABLE_NATIVE_INDEX=1 可一键回退 TS 索引路径', () => {
  const previous = process.env.MAHARNESS_DISABLE_NATIVE_INDEX;
  process.env.MAHARNESS_DISABLE_NATIVE_INDEX = '1';
  try {
    assert.equal(nativeIndexAvailable(), false);
    assert.equal(indexWorkspaceNative(process.cwd(), { maxFileBytes: 1, maxFiles: 1, maxBytes: 1 }), undefined);
  } finally {
    if (previous === undefined) delete process.env.MAHARNESS_DISABLE_NATIVE_INDEX;
    else process.env.MAHARNESS_DISABLE_NATIVE_INDEX = previous;
  }
});
