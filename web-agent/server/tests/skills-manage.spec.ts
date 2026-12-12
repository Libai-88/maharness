/**
 * server/tests/skills-manage.spec.ts —— 技能文件夹导入的安全边界
 *
 * 覆盖：正常导入、重名/大小写冲突、根目录与内部 symlink 拒绝、缺 SKILL.md、remote 模式禁用。
 * 路由不依赖真实插件服务，用最小 Express app 直接挂载 registerSkillImportRoute。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import type { RouteDeps } from '../routes/shared';
import { registerSkillImportRoute } from '../routes/skills-manage';

const root = mkdtempSync(join(tmpdir(), 'mh-skill-import-'));
const dataDir = join(root, 'data');
let server: Server;
let base = '';
let invalidated = 0;

function makeSkill(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: test skill\n---\n\n# ${name}\n`, 'utf8');
}

async function post(body: unknown): Promise<Response> {
  return fetch(`${base}/api/skills/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

before(async () => {
  mkdirSync(dataDir, { recursive: true });
  const app = express();
  app.use(express.json());
  registerSkillImportRoute(app, { kernel: { rootDir: root, paths: { data: dataDir } } } as unknown as RouteDeps, {
    getSkillsService: () => ({ invalidateCache: () => (invalidated += 1) }),
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('技能文件夹导入', () => {
  test('正常导入后落到 data/skills/<name>，并刷新技能缓存', async () => {
    const source = join(root, 'valid-source');
    makeSkill(source, 'valid-skill');
    const response = await post({ path: source });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { ok: boolean; name: string; files: number; bytes: number };
    assert.equal(body.ok, true);
    assert.equal(body.name, 'valid-skill');
    assert.equal(body.files, 1);
    assert.ok(body.bytes > 0);
    assert.equal(existsSync(join(dataDir, 'skills', 'valid-skill', 'SKILL.md')), true);
    assert.equal(invalidated, 1);
  });

  test('同名与仅大小写不同的技能都拒绝，避免 Linux/Windows 行为分叉', async () => {
    const first = join(root, 'case-source');
    makeSkill(first, 'CaseSkill');
    assert.equal((await post({ path: first })).status, 200);
    const duplicate = await post({ path: first });
    assert.equal(duplicate.status, 400);
    assert.match(String(((await duplicate.json()) as { error?: string }).error), /已安装/);
    const lower = join(root, 'case-lower-source');
    makeSkill(lower, 'caseskill');
    const caseVariant = await post({ path: lower });
    assert.equal(caseVariant.status, 400);
    assert.match(String(((await caseVariant.json()) as { error?: string }).error), /已安装/);
  });

  test('根目录是符号链接时拒绝', async (t) => {
    const target = join(root, 'link-target');
    makeSkill(target, 'link-root');
    const link = join(root, 'link-root-source');
    try {
      symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      t.skip('当前环境不允许创建符号链接');
      return;
    }
    const response = await post({ path: link });
    assert.equal(response.status, 400);
    assert.match(String(((await response.json()) as { error?: string }).error), /符号链接/);
  });

  test('文件夹内部含 symlink 时拒绝，不留半成品', async (t) => {
    const outside = join(root, 'outside-secret');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.txt'), 'secret', 'utf8');
    const source = join(root, 'inner-link-source');
    makeSkill(source, 'inner-link');
    try {
      symlinkSync(outside, join(source, 'linked-dir'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      t.skip('当前环境不允许创建符号链接');
      return;
    }
    const response = await post({ path: source });
    assert.equal(response.status, 400);
    assert.match(String(((await response.json()) as { error?: string }).error), /普通文件和目录/);
    assert.equal(existsSync(join(dataDir, 'skills', 'inner-link')), false);
  });

  test('缺少 SKILL.md 或远程模式都拒绝', async () => {
    const empty = join(root, 'empty-skill');
    mkdirSync(empty, { recursive: true });
    const missing = await post({ path: empty });
    assert.equal(missing.status, 400);
    assert.match(String(((await missing.json()) as { error?: string }).error), /SKILL\.md/);

    const source = join(root, 'remote-source');
    makeSkill(source, 'remote-skill');
    process.env.MAHARNESS_MODE = 'remote';
    try {
      const remote = await post({ path: source });
      assert.equal(remote.status, 400);
      assert.match(String(((await remote.json()) as { error?: string }).error), /本机/);
    } finally {
      delete process.env.MAHARNESS_MODE;
    }
  });

  test('超过文件数配额返回 413，且不留下半成品', async () => {
    const source = join(root, 'quota-source');
    makeSkill(source, 'quota-skill');
    writeFileSync(join(source, 'extra-1.txt'), '1', 'utf8');
    writeFileSync(join(source, 'extra-2.txt'), '2', 'utf8');
    process.env.MAHARNESS_SKILL_IMPORT_MAX_FILES = '2';
    try {
      const response = await post({ path: source });
      assert.equal(response.status, 413);
      assert.match(String(((await response.json()) as { error?: string }).error), /文件数超过导入上限/);
      assert.equal(existsSync(join(dataDir, 'skills', 'quota-skill')), false);
    } finally {
      delete process.env.MAHARNESS_SKILL_IMPORT_MAX_FILES;
    }
  });

  test('超过字节配额返回 413', async () => {
    const source = join(root, 'bytes-source');
    makeSkill(source, 'bytes-skill');
    process.env.MAHARNESS_SKILL_IMPORT_MAX_BYTES = '10';
    try {
      const response = await post({ path: source });
      assert.equal(response.status, 413);
      assert.match(String(((await response.json()) as { error?: string }).error), /超过导入上限/);
    } finally {
      delete process.env.MAHARNESS_SKILL_IMPORT_MAX_BYTES;
    }
  });
});
