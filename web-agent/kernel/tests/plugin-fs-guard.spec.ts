import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { installFilesystemGuard, isFilesystemAllowed } from '../plugin-fs-guard';
import { validateRuntimePermissions } from '../plugin-loader';
import type { PluginManifest } from '../types';

describe('plugin filesystem guard', () => {
  it('storage 只允许插件存储目录写入', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-fsguard-'));
    try {
      const storage = join(root, 'storage');
      const outside = join(root, 'outside');
      mkdirSync(storage);
      mkdirSync(outside);
      const policy = { mode: 'storage' as const, storageDir: storage };
      assert.equal(isFilesystemAllowed(join(storage, 'a.json'), policy, 'write'), true);
      assert.equal(isFilesystemAllowed(join(outside, 'a.txt'), policy, 'write'), false);
      assert.equal(isFilesystemAllowed(join(outside, 'a.txt'), policy, 'read'), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('sandbox 允许工作区读写，sandbox 之外仍拒绝', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-fsguard-'));
    try {
      const storage = join(root, 'storage');
      const workspace = join(root, 'workspace');
      const outside = join(root, 'outside');
      for (const dir of [storage, workspace, outside]) mkdirSync(dir);
      const policy = { mode: 'sandbox' as const, storageDir: storage, sandboxRoot: workspace };
      assert.equal(isFilesystemAllowed(join(workspace, 'src', 'a.ts'), policy, 'write'), true);
      assert.equal(isFilesystemAllowed(join(workspace, 'src', 'a.ts'), policy, 'read'), true);
      assert.equal(isFilesystemAllowed(join(outside, 'a.ts'), policy, 'read'), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('readOnlyRoots 只放行读取，不放行写入', () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-fsguard-'));
    try {
      const storage = join(root, 'storage');
      const assets = join(root, 'assets');
      for (const dir of [storage, assets]) mkdirSync(dir);
      const policy = { mode: 'none' as const, storageDir: storage, readOnlyRoots: [assets] };
      assert.equal(isFilesystemAllowed(join(assets, 'template.md'), policy, 'read'), true);
      assert.equal(isFilesystemAllowed(join(assets, 'template.md'), policy, 'write'), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('非 full 文件系统权限必须使用 process 执行模式', () => {
    const base = {
      apiVersion: 2,
      id: 'demo',
      name: 'Demo',
      version: '1.0.0',
      entry: 'index.ts',
      permissions: { capabilities: {}, runtime: { filesystem: 'storage' } },
    } as unknown as PluginManifest;
    assert.throws(() => validateRuntimePermissions(base), /execution.mode=process/);
    assert.doesNotThrow(() =>
      validateRuntimePermissions({
        ...base,
        execution: { mode: 'process' },
      } as PluginManifest),
    );
    assert.doesNotThrow(() =>
      validateRuntimePermissions({
        ...base,
        permissions: { capabilities: {}, runtime: { filesystem: 'full' } },
      } as PluginManifest),
    );
  });

  // 守卫是进程级、一次性安装，装完会包住全局 fs，因此本用例必须留在文件最后。
  it('安装后覆盖目录枚举/链接/统计/glob/元数据入口，且不误伤允许目录', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mh-fsguard-install-'));
    const storage = join(root, 'storage');
    mkdirSync(storage);
    writeFileSync(join(storage, 'ok.txt'), 'OK');
    const outside = join(dirname(root), `mh-fsguard-absent-${process.pid}`);
    installFilesystemGuard({ mode: 'sandbox', storageDir: storage, sandboxRoot: root });

    const denied = (run: () => unknown): boolean => {
      try {
        run();
        return false;
      } catch (error) {
        return /拒绝/.test(String(error));
      }
    };
    // 修复前这些入口根本不经过守卫：opendir 能列出任意目录，glob 甚至静默返回结果而不报错。
    assert.equal(
      denied(() => fs.opendirSync(outside)),
      true,
      'opendirSync 必须被拒绝',
    );
    assert.equal(
      denied(() => fs.opendir(outside, () => {})),
      true,
      'opendir 必须被拒绝',
    );
    assert.equal(
      denied(() => fs.readlinkSync(outside)),
      true,
      'readlinkSync 必须被拒绝',
    );
    assert.equal(
      denied(() => fs.statfsSync(outside)),
      true,
      'statfsSync 必须被拒绝',
    );
    assert.equal(
      denied(() => fs.globSync('*', { cwd: outside })),
      true,
      'glob 入参是模式而非路径，按 fail-closed 拒绝',
    );
    assert.equal(
      denied(() => fs.chownSync(outside, 0, 0)),
      true,
      'chownSync 必须被拒绝',
    );
    assert.equal(
      denied(() => fs.lutimesSync(outside, new Date(), new Date())),
      true,
      'lutimesSync 必须被拒绝',
    );
    assert.equal(
      denied(() => fs.readFileSync(outside, 'utf8')),
      true,
      '单路径读取仍拒绝',
    );
    await assert.rejects(async () => fs.promises.opendir(outside), /拒绝/, 'promises 表面同样生效');

    // 允许目录内的读写不受影响
    assert.equal(readFileSync(join(storage, 'ok.txt'), 'utf8'), 'OK');
    writeFileSync(join(storage, 'new.txt'), 'x');
    assert.deepEqual(fs.readdirSync(storage).sort(), ['new.txt', 'ok.txt']);
    const dir = fs.opendirSync(storage);
    assert.ok(dir.readSync(), '允许目录仍可枚举');
    dir.closeSync();
    rmSync(root, { recursive: true, force: true });
  });
});
