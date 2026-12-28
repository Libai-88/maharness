import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteFileSync, ConcurrentWriteError, fileRevisionSync } from '../atomic-file';

const root = mkdtempSync(join(tmpdir(), 'maharness-atomic-file-'));
after(() => rmSync(root, { recursive: true, force: true }));

describe('atomicWriteFileSync', () => {
  test('pre-commit failure preserves the previous complete file and cleans its temp file', () => {
    const target = join(root, 'config.json');
    const original = '{"agent":{"maxTurns":12}}\n';
    writeFileSync(target, original, 'utf8');

    assert.throws(
      () =>
        atomicWriteFileSync(target, '{"agent":{"maxTurns":20}}\n', {
          beforeRename: () => {
            throw new Error('injected pre-commit failure');
          },
        }),
      /injected pre-commit failure/,
    );

    assert.equal(readFileSync(target, 'utf8'), original);
    assert.deepEqual(readdirSync(root), ['config.json']);
  });

  test('successful replacement writes complete contents and removes the temporary file', () => {
    const target = join(root, 'rules.json');
    atomicWriteFileSync(target, '{"rules":[]}\n');
    assert.equal(readFileSync(target, 'utf8'), '{"rules":[]}\n');
    assert.deepEqual(readdirSync(root).sort(), ['config.json', 'rules.json']);
  });

  test('跨卷 EXDEV 时回退 copy+unlink，目标与临时文件都得到正确清理', () => {
    const target = join(root, 'exdev.json');
    writeFileSync(target, 'v1', 'utf8');
    const exdev = Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' });
    atomicWriteFileSync(target, 'v2', {
      renameImpl: () => {
        throw exdev;
      },
    });
    assert.equal(readFileSync(target, 'utf8'), 'v2');
    assert.ok(!readdirSync(root).some((name) => name.startsWith('.exdev.json.') && name.endsWith('.tmp')));
  });

  test('Windows 长路径（>260 字符）仍可原子写入并在失败注入时保留旧目标', () => {
    const deep = join(root, 'long', ...Array.from({ length: 14 }, (_, i) => `segment-${i}-${'x'.repeat(18)}`), 'nested.json');
    atomicWriteFileSync(deep, 'deep-v1');
    assert.equal(readFileSync(deep, 'utf8'), 'deep-v1');
    assert.throws(() =>
      atomicWriteFileSync(deep, 'deep-v2', {
        beforeRename: () => {
          throw new Error('long-path-failure');
        },
      }),
    );
    assert.equal(readFileSync(deep, 'utf8'), 'deep-v1');
  });

  test('optimistic revision rejects an external change and preserves the newer file', () => {
    const target = join(root, 'concurrent.json');
    writeFileSync(target, 'v1', 'utf8');
    const expected = fileRevisionSync(target);
    assert.throws(
      () =>
        atomicWriteFileSync(target, 'local-v2', {
          expectedRevision: expected,
          beforeRename: () => writeFileSync(target, 'external-v2', 'utf8'),
        }),
      (error: unknown) => error instanceof ConcurrentWriteError && error.code === 'concurrent_write',
    );
    assert.equal(readFileSync(target, 'utf8'), 'external-v2');
    assert.ok(!readdirSync(root).some((name) => name.includes('concurrent.json.') && name.endsWith('.tmp')));
  });
});
