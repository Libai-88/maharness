/**
 * skill-sync 的定点补测（原 coverage-gaps.spec.ts 中的 skillsSync 段）。
 * 模块按 ADR 0006 保留为内核跨插件机制，测试留在 kernel/tests。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  copyListedFiles,
  isValidVersionRange,
  listTreeWithHashes,
  normalizeManifest,
  satisfiesVersionRange,
  validateLockFile,
} from '../skillsSync';

const tmp = (() => {
  const dirs: string[] = [];
  return {
    make(): string {
      const dir = mkdtempSync(join(tmpdir(), 'skill-sync-coverage-'));
      dirs.push(dir);
      return dir;
    },
    cleanup(): void {
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    },
  };
})();
test.after(() => tmp.cleanup());

test('skillsSync：版本范围语义', () => {
  assert.equal(isValidVersionRange('*'), true);
  assert.equal(isValidVersionRange('^1.2.0'), true);
  assert.equal(isValidVersionRange('>=1.0.0 <2.0.0'), true);
  assert.equal(isValidVersionRange('1.0.0 || 2.0.0'), true);
  assert.equal(isValidVersionRange(''), false);
  assert.equal(isValidVersionRange('~'), false);
  assert.equal(satisfiesVersionRange('1.2.3', '^1.0.0'), true);
  assert.equal(satisfiesVersionRange('2.0.0', '^1.0.0'), false);
  assert.equal(satisfiesVersionRange('not-a-version', '*'), false);
});

test('skillsSync：锁文件依赖图校验（缺依赖 / 版本不满足 / 环）', () => {
  assert.equal(validateLockFile({ skills: { a: { version: '1.0.0' } } } as never).ok, true);
  const missing = validateLockFile({ skills: { a: { version: '1.0.0', requires: ['nosuch'] } } } as never).errors;
  assert.ok(missing.some((error) => error.includes('依赖不存在')));
  const unsat = validateLockFile({ skills: { a: { version: '1.0.0', requires: ['b@^2.0.0'] }, b: { version: '1.5.0' } } } as never).errors;
  assert.ok(unsat.some((error) => error.includes('不满足实际版本')));
  const cycle = validateLockFile({
    skills: { a: { version: '1.0.0', requires: ['b'] }, b: { version: '1.0.0', requires: ['a'] } },
  } as never).errors;
  assert.ok(cycle.some((error) => error.includes('环')));
  const badName = validateLockFile({ skills: { 'bad name': { version: '1.0.0' } } } as never).errors;
  assert.ok(badName.some((error) => error.includes('技能名非法')));
});

test('skillsSync：清单归一化与文件清单落地', () => {
  const objectForm = normalizeManifest({ files: { 'SKILL.md': 'A'.repeat(64) } } as never);
  assert.equal(objectForm.map?.get('SKILL.md'), 'a'.repeat(64));
  const arrayForm = normalizeManifest({ files: [{ path: './SKILL.md', sha256: 'B'.repeat(64) }] } as never);
  assert.equal(arrayForm.map?.get('SKILL.md'), 'b'.repeat(64));
  assert.ok(normalizeManifest({ files: [{ path: 'x', sha256: 'short' }] } as never).map?.get('x') === 'short');
  assert.match(normalizeManifest({ files: 'nope' } as never).error ?? '', /须为/);

  const src = tmp.make();
  const dest = tmp.make();
  writeFileSync(join(src, 'SKILL.md'), '# 技能');
  assert.equal(listTreeWithHashes(src).length, 1);
  // 越界路径必须被拒绝（返回 0 而不是抛出）
  assert.equal(copyListedFiles(src, dest, ['SKILL.md', '../escape.md']), 1);
  assert.equal(listTreeWithHashes(dest)[0]?.path, 'SKILL.md');
});
