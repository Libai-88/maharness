import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readText } from './helpers';

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('eval task helpers', () => {
  test('readText 去掉 UTF-8 BOM，避免 PowerShell 写文件被误判为坏 JSON', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'mh-eval-helpers-'));
    dirs.push(workspace);
    writeFileSync(join(workspace, 'config.json'), '\uFEFF{"port":4000}');
    assert.equal(readText(workspace, 'config.json'), '{"port":4000}');
  });
});
