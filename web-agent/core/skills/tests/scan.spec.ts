import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createSkillScanner, type SkillEntry, type SkillSource } from '../scan';

let root = '';
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = '';
});

function writeSkill(dir: string, name: string, description: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n`);
}

function entryReader(dir: string, name: string, source: SkillSource): SkillEntry | null {
  const file = join(dir, 'SKILL.md');
  if (!existsSync(file)) return null;
  const body = readFileSync(file, 'utf8');
  const description = /description:\s*(.+)/.exec(body)?.[1] ?? '';
  return { name, description, source, dir };
}

describe('技能扫描缓存', () => {
  it('超过 maxEntries 时淘汰最久未使用工作区，重新扫描能读到新内容', () => {
    root = mkdtempSync(join(tmpdir(), 'mh-scan-lru-'));
    const user = join(root, 'user-skills');
    const builtin = join(root, 'builtin');
    const a = join(root, 'workspace-a');
    const b = join(root, 'workspace-b');
    const skillA = join(a, '.maharness', 'skills', 'demo-a');
    writeSkill(skillA, 'demo-a', 'v1');
    mkdirSync(b, { recursive: true });
    mkdirSync(user, { recursive: true });
    mkdirSync(builtin, { recursive: true });

    const scanner = createSkillScanner({
      userSkillsDir: user,
      vendorDir: join(root, 'vendor'),
      builtinDir: builtin,
      projectDirs: ['.maharness/skills'],
      defaultRoot: () => a,
      ttl: 60_000,
      maxEntries: 1,
      readEntry: entryReader,
    });
    assert.equal(scanner.scan(a).entries.find((entry) => entry.name === 'demo-a')?.description, 'v1');
    writeSkill(skillA, 'demo-a', 'v2');
    scanner.scan(b);
    assert.equal(scanner.scan(a).entries.find((entry) => entry.name === 'demo-a')?.description, 'v2', 'A 应已被淘汰');
  });

  it('重复的 project 目录只扫描一次，避免同名技能被标记 shadowed', () => {
    root = mkdtempSync(join(tmpdir(), 'mh-scan-dedupe-'));
    const workspace = join(root, 'workspace');
    const skillDir = join(workspace, '.maharness', 'skills', 'dup-demo');
    writeSkill(skillDir, 'dup-demo', 'dedupe');
    mkdirSync(join(root, 'user-skills'), { recursive: true });
    mkdirSync(join(root, 'builtin'), { recursive: true });

    const scanner = createSkillScanner({
      userSkillsDir: join(root, 'user-skills'),
      vendorDir: join(root, 'vendor'),
      builtinDir: join(root, 'builtin'),
      projectDirs: ['.maharness/skills', '.maharness/skills'],
      defaultRoot: () => workspace,
      ttl: 60_000,
      readEntry: entryReader,
    });
    const result = scanner.scan(workspace);
    assert.equal(result.entries.filter((entry) => entry.name === 'dup-demo').length, 1);
    assert.deepEqual(result.index.get('dup-demo')?.shadows, []);
  });
});
