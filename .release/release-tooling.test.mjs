import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as tar from 'tar';
import { generateSigningKeyPair, signContent, verifyContent } from './lib/minisign.mjs';
import { buildReleaseAssets, collectArtifactMetadata, writeChecksumFile } from './build-release-assets.mjs';
import { parseChecksums, sha256File, verifyChecksums } from './lib/release-utils.mjs';
import { buildRollbackCommitMessage, parseRollbackArgs, performRollback, PROTECTED_PATHS } from './rollback.mjs';
import { syncVersion } from './sync-version.mjs';
import { validateReleaseManifest } from './verify-release.mjs';

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeFixture(root) {
  mkdirSync(join(root, 'web-agent/ui/dist'), { recursive: true });
  writeFileSync(
    join(root, 'web-agent/package.json'),
    `${JSON.stringify({ name: 'maharness', version: '0.2.0', engines: { node: '>=20.6' } }, null, 2)}\n`,
  );
  writeFileSync(
    join(root, 'web-agent/package-lock.json'),
    `${JSON.stringify({ name: 'maharness', version: '0.2.0', packages: { '': { name: 'maharness', version: '0.2.0', dependencies: { express: '^5.1.0' } } } }, null, 2)}\n`,
  );
  writeFileSync(
    join(root, 'web-agent/ui/package.json'),
    `${JSON.stringify({ name: 'maharness-ui', version: '0.2.0' }, null, 2)}\n`,
  );
  writeFileSync(
    join(root, 'web-agent/ui/package-lock.json'),
    `${JSON.stringify({ name: 'maharness-ui', version: '0.2.0', packages: { '': { name: 'maharness-ui', version: '0.2.0' } } }, null, 2)}\n`,
  );
  mkdirSync(join(root, 'desktop/src-tauri'), { recursive: true });
  writeFileSync(join(root, 'desktop/package.json'), `${JSON.stringify({ name: 'maharness-desktop', version: '0.2.0' }, null, 2)}\n`);
  writeFileSync(
    join(root, 'desktop/package-lock.json'),
    `${JSON.stringify({ name: 'maharness-desktop', version: '0.2.0', packages: { '': { name: 'maharness-desktop', version: '0.2.0' } } }, null, 2)}\n`,
  );
  writeFileSync(join(root, 'desktop/src-tauri/tauri.conf.json'), `${JSON.stringify({ productName: 'maharness', version: '0.2.0' }, null, 2)}\n`);
  writeFileSync(
    join(root, 'desktop/src-tauri/Cargo.toml'),
    '[package]\nname = "maharness-desktop"\nversion = "0.2.0"\nedition = "2024"\n',
  );
  writeFileSync(
    join(root, 'desktop/src-tauri/Cargo.lock'),
    '[[package]]\nname = "maharness-desktop"\nversion = "0.2.0"\n',
  );
  writeFileSync(join(root, 'README.md'), '# maharness\n\n- 当前版本 `0.2.0`（插件 API 3.0.0）\n');
  writeFileSync(join(root, 'web-agent/ui/dist/index.html'), '<!doctype html><html><body>ok</body></html>\n');
}

function gitInit(root) {
  execFileSync('git', ['init', '-b', 'maharness'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test Bot'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
}

test('syncVersion 同步四处版本事实源与 README，且非法版本提前失败不落盘', () => {
  const root = tempDir('maharness-sync-');
  try {
    writeFixture(root);
    assert.throws(() => syncVersion(root, 'not-semver'), /非法版本号/);
    const result = syncVersion(root, '0.3.0');
    assert.equal(result.version, '0.3.0');
    assert.ok(result.changed.includes('web-agent/package.json'));
    assert.equal(JSON.parse(readFileSync(join(root, 'web-agent/package.json'), 'utf8')).version, '0.3.0');
    const lock = JSON.parse(readFileSync(join(root, 'web-agent/package-lock.json'), 'utf8'));
    assert.equal(lock.version, '0.3.0');
    assert.equal(lock.packages[''].version, '0.3.0');
    assert.equal(lock.packages[''].dependencies.express, '^5.1.0');
    assert.equal(JSON.parse(readFileSync(join(root, 'web-agent/ui/package.json'), 'utf8')).version, '0.3.0');
    assert.equal(JSON.parse(readFileSync(join(root, 'web-agent/ui/package-lock.json'), 'utf8')).version, '0.3.0');
    assert.equal(JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8')).version, '0.3.0');
    const desktopLock = JSON.parse(readFileSync(join(root, 'desktop/package-lock.json'), 'utf8'));
    assert.equal(desktopLock.version, '0.3.0');
    assert.equal(desktopLock.packages[''].version, '0.3.0');
    assert.equal(JSON.parse(readFileSync(join(root, 'desktop/src-tauri/tauri.conf.json'), 'utf8')).version, '0.3.0');
    assert.match(readFileSync(join(root, 'desktop/src-tauri/Cargo.toml'), 'utf8'), /version = "0\.3\.0"/);
    assert.match(readFileSync(join(root, 'desktop/src-tauri/Cargo.lock'), 'utf8'), /name = "maharness-desktop"\nversion = "0\.3\.0"/);
    assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /当前版本 `0\.3\.0`/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const missingReadme = tempDir('maharness-sync-missing-');
  try {
    writeFixture(missingReadme);
    writeFileSync(join(missingReadme, 'README.md'), '# no version marker\n');
    assert.throws(() => syncVersion(missingReadme, '0.3.0'), /缺少“当前版本/);
    assert.equal(JSON.parse(readFileSync(join(missingReadme, 'web-agent/package.json'), 'utf8')).version, '0.2.0');
  } finally {
    rmSync(missingReadme, { recursive: true, force: true });
  }
});

test('SHA256SUMS 解析与校验能发现篡改、缺失、多余资产和路径穿越', async () => {
  const root = tempDir('maharness-checksum-');
  try {
    writeFileSync(join(root, 'a.bin'), 'alpha');
    writeFileSync(join(root, 'b.bin'), 'beta');
    const metadata = collectArtifactMetadata(root, ['SHA256SUMS']);
    assert.deepEqual(metadata.map((entry) => entry.name), ['a.bin', 'b.bin']);
    writeChecksumFile(root, metadata);
    const entries = parseChecksums(readFileSync(join(root, 'SHA256SUMS'), 'utf8'));
    assert.equal(entries.length, 2);
    const files = ['a.bin', 'b.bin', 'SHA256SUMS'];
    assert.equal(verifyChecksums(root, entries, files), 2);

    writeFileSync(join(root, 'a.bin'), 'tampered');
    assert.throws(() => verifyChecksums(root, entries, files), /校验不一致：a\.bin/);
    assert.throws(() => verifyChecksums(root, entries, ['a.bin']), /缺少资产：b\.bin/);
    assert.throws(() => verifyChecksums(root, entries, [...files, 'extra.bin']), /多余资产：extra\.bin/);
    assert.throws(() => parseChecksums(`${'0'.repeat(64)}  ../escape\n`), /文件名非法/);
    assert.throws(
      () => parseChecksums(`${'0'.repeat(64)}  same\n${'1'.repeat(64)}  same\n`),
      /重复文件/,
    );
    assert.equal(sha256File(join(root, 'b.bin')).length, 64);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildReleaseAssets 生成源码包、UI 包、RELEASE.json 与可校验 SHA256SUMS', async () => {
  const root = tempDir('maharness-release-');
  try {
    writeFixture(root);
    gitInit(root);
    const version = '0.3.0';
    writeFileSync(
      join(root, 'web-agent/package.json'),
      `${JSON.stringify({ name: 'maharness', version, engines: { node: '>=20.6' } }, null, 2)}\n`,
    );
    writeFileSync(join(root, 'README.md'), `# maharness\n\n- 当前版本 \`${version}\`\n`);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'feat: release fixture'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['tag', '-a', `v${version}`, '-m', `v${version}`], { cwd: root });
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    const result = await buildReleaseAssets(
      {
        tag: `v${version}`,
        version,
        uiDist: 'web-agent/ui/dist',
        out: 'release-assets',
        testedSha: commit,
        workflowRunUrl: 'https://example.test/actions/runs/1',
        sbom: false,
      },
      root,
    );
    const outDir = join(root, 'release-assets');
    for (const name of [
      `maharness-${version}.tar.gz`,
      `maharness-${version}-ui.tar.gz`,
      'RELEASE.json',
      'SHA256SUMS',
    ]) {
      assert.ok(existsSync(join(outDir, name)), `缺少 ${name}`);
    }
    const manifest = JSON.parse(readFileSync(join(outDir, 'RELEASE.json'), 'utf8'));
    assert.equal(manifest.tag, `v${version}`);
    assert.equal(manifest.releaseCommit, commit);
    assert.equal(manifest.testedCommit, commit);
    validateReleaseManifest(manifest, {
      tag: `v${version}`,
      version,
      expectedCommit: commit,
      requireSbom: false,
    });
    const entries = parseChecksums(readFileSync(join(outDir, 'SHA256SUMS'), 'utf8'));
    const files = [...result.checksumEntries.map((entry) => entry.name), 'SHA256SUMS'];
    assert.ok(verifyChecksums(outDir, entries, files) >= 3);

    const uiList = [];
    await tar.t({ file: join(outDir, `maharness-${version}-ui.tar.gz`), onReadEntry: (entry) => uiList.push(entry.path) });
    assert.ok(uiList.some((entryPath) => entryPath.endsWith('index.html')), `UI 包缺少 index.html：${uiList.join(',')}`);
    assert.ok(uiList.every((entryPath) => entryPath.startsWith(`maharness-${version}-ui`)), 'UI 包顶层前缀不正确');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('validateReleaseManifest 与 rollback 提交信息/参数校验', () => {
  const manifest = {
    version: '0.3.0',
    tag: 'v0.3.0',
    releaseCommit: 'a'.repeat(40),
    testedCommit: 'b'.repeat(40),
    artifacts: [
      { name: 'maharness-0.3.0.tar.gz' },
      { name: 'maharness-0.3.0-ui.tar.gz' },
      { name: 'maharness-0.3.0-sbom-server.cdx.json' },
      { name: 'maharness-0.3.0-sbom-ui.cdx.json' },
    ],
  };
  assert.equal(validateReleaseManifest(manifest, { tag: 'v0.3.0', version: '0.3.0' }), true);
  assert.throws(
    () => validateReleaseManifest({ ...manifest, tag: 'v0.2.9' }, { tag: 'v0.3.0', version: '0.3.0' }),
    /tag=.*不一致/,
  );
  assert.throws(
    () => validateReleaseManifest({ ...manifest, artifacts: [] }, { tag: 'v0.3.0', version: '0.3.0' }),
    /artifacts 为空/,
  );
  const args = parseRollbackArgs(['--target', 'v0.2.0', '--reason', '回归失败', '--dry-run', 'true']);
  assert.deepEqual({ target: args.target, reason: args.reason, dryRun: args.dryRun }, {
    target: 'v0.2.0',
    reason: '回归失败',
    dryRun: true,
  });
  assert.throws(() => parseRollbackArgs(['--target', 'main', '--reason', 'x']), /必须/);
  assert.throws(() => parseRollbackArgs(['--target', 'v0.2.0']), /缺少 --reason/);
  const message = buildRollbackCommitMessage({
    target: 'v0.2.0',
    reason: '线上回归失败',
    previousHead: 'deadbeef',
    commits: ['abc123\tfeat: broken'],
    runUrl: 'https://example.test/run/1',
  });
  assert.match(message, /^revert: 回滚至 v0\.2\.0\n/);
  assert.match(message, /被回滚提交：\n- abc123\tfeat: broken/);
  assert.match(message, /执行工作流：https:\/\/example\.test\/run\/1/);
  assert.deepEqual(PROTECTED_PATHS, ['.github', '.release', 'release.config.mjs', 'CHANGELOG.md']);
});

test('rollback 真实推送保留自动化基础设施与 CHANGELOG，并回滚产品文件', () => {
  const root = tempDir('maharness-rollback-real-');
  const bare = tempDir('maharness-rollback-origin-');
  try {
    execFileSync('git', ['init', '--bare', '--initial-branch=maharness', bare], { stdio: 'ignore' });
    gitInit(root);
    writeFixture(root);
    mkdirSync(join(root, '.github/workflows'), { recursive: true });
    mkdirSync(join(root, '.release'), { recursive: true });
    writeFileSync(join(root, '.github/workflows/ci.yml'), 'name: CI-v1\n');
    writeFileSync(join(root, '.release/marker.txt'), 'v1\n');
    writeFileSync(join(root, 'release.config.mjs'), 'export default {};\n');
    writeFileSync(join(root, 'CHANGELOG.md'), '# 更新日志\n\n## [0.2.0]\n');
    writeFileSync(join(root, 'app.txt'), 'v1\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'feat: base'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['tag', 'v0.2.0'], { cwd: root });

    writeFileSync(join(root, '.github/workflows/ci.yml'), 'name: CI-v2\n');
    writeFileSync(join(root, '.release/marker.txt'), 'v2\n');
    writeFileSync(join(root, 'CHANGELOG.md'), '# 更新日志\n\n## [0.3.0]\n\n## [0.2.0]\n');
    writeFileSync(join(root, 'app.txt'), 'broken\n');
    writeFileSync(join(root, 'added-later.txt'), 'remove me\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'feat: broken change'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', bare], { cwd: root });
    execFileSync('git', ['push', 'origin', 'HEAD:maharness'], { cwd: root, stdio: 'ignore' });

    const result = performRollback(
      { target: 'v0.2.0', reason: '线上回归失败', dryRun: false, runUrl: 'https://example.test/run/3' },
      root,
    );
    const text = (file) => readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(result.dryRun, false);
    assert.notEqual(result.newHead, result.head);
    assert.equal(text('app.txt'), 'v1\n');
    assert.equal(existsSync(join(root, 'added-later.txt')), false);
    assert.equal(text('.github/workflows/ci.yml'), 'name: CI-v2\n');
    assert.equal(text('.release/marker.txt'), 'v2\n');
    assert.equal(text('release.config.mjs'), 'export default {};\n');
    assert.match(text('CHANGELOG.md'), /0\.3\.0/);
    const subject = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: root, encoding: 'utf8' }).trim();
    assert.equal(subject, 'revert: 回滚至 v0.2.0');
    const remoteHead = execFileSync('git', ['rev-parse', 'maharness'], { cwd: bare, encoding: 'utf8' }).trim();
    assert.equal(remoteHead, result.newHead);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
});

test('rollback dry-run 校验祖先关系且不改动工作区', () => {
  const root = tempDir('maharness-rollback-');
  try {
    writeFixture(root);
    gitInit(root);
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'feat: base'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['tag', 'v0.2.0'], { cwd: root });
    writeFileSync(join(root, 'README.md'), '# maharness\n\n- 当前版本 `0.2.0`\n- next\n');
    execFileSync('git', ['add', '-A'], { cwd: root });
    execFileSync('git', ['commit', '-m', 'fix: follow-up'], { cwd: root, stdio: 'ignore' });
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const result = performRollback(
      { target: 'v0.2.0', reason: '演练', dryRun: true, runUrl: 'https://example.test/run/2' },
      root,
    );
    assert.equal(result.dryRun, true);
    assert.equal(result.commits.length, 1);
    const after = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    assert.equal(after, before);
    assert.throws(
      () => performRollback({ target: 'v9.9.9', reason: 'x', dryRun: true }, root),
      /目标 tag 不存在/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('minisign 发布签名：往返校验通过，篡改内容/时间戳/换公钥均拒绝', () => {
  const keys = generateSigningKeyPair();
  const content = Buffer.from('release artifact bytes');
  const sig = signContent(content, keys.secretKey, { timestamp: 1767225600, fileName: 'setup.exe' });
  const ok = verifyContent(content, sig, keys.publicKey);
  assert.equal(ok.ok, true);
  assert.equal(ok.trustedComment, 'timestamp:1767225600\tfile:setup.exe');
  assert.equal(verifyContent(Buffer.from('tampered bytes'), sig, keys.publicKey).ok, false);
  assert.equal(verifyContent(content, sig.replace('timestamp:1767225600', 'timestamp:1767225601'), keys.publicKey).ok, false);
  assert.equal(verifyContent(content, sig, generateSigningKeyPair().publicKey).ok, false);
});

test('随包 verify-updater-signature.mjs 与发布签名格式互通（离线校验脚本）', () => {
  const dir = tempDir('maharness-sig-');
  try {
    const keys = generateSigningKeyPair();
    const file = join(dir, 'setup.exe');
    const sigFile = join(dir, 'setup.exe.sig');
    writeFileSync(file, 'installer-bytes');
    writeFileSync(sigFile, signContent(readFileSync(file), keys.secretKey, { timestamp: 1767225600, fileName: 'setup.exe' }));
    const script = join(process.cwd(), 'web-agent', 'scripts', 'verify-updater-signature.mjs');
    const output = execFileSync(process.execPath, [script, file, sigFile, keys.publicKey], { encoding: 'utf8' });
    assert.match(output, /^ok timestamp:1767225600\tfile:setup\.exe/);
    writeFileSync(file, 'tampered');
    assert.throws(() => execFileSync(process.execPath, [script, file, sigFile, keys.publicKey], { stdio: 'pipe' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
