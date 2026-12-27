#!/usr/bin/env node
/**
 * 生成可追溯的 GitHub Release 资产：
 * - maharness-<version>.tar.gz       源码快照（git archive，可完整重现）
 * - maharness-<version>-ui.tar.gz    CI 已构建并通过 E2E 的前端静态产物
 * - maharness-<version>-sbom-*.cdx.json  CycloneDX SBOM（服务端 / UI 生产依赖）
 * - RELEASE.json                     版本、tag、commit、测试 commit、产物摘要
 * - SHA256SUMS                       标准 sha256sum -c 可校验清单
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tar from 'tar';
import {
  assertReleaseTag,
  assertSemver,
  formatChecksums,
  sha256File,
} from './lib/release-utils.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function parseBuildArgs(argv) {
  const args = { sbom: true };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--skip-sbom') {
      args.sbom = false;
      continue;
    }
    if (!key.startsWith('--')) throw new Error(`未知参数：${key}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`参数缺少值：${key}`);
    i += 1;
    switch (key) {
      case '--tag':
        args.tag = value;
        break;
      case '--version':
        args.version = value;
        break;
      case '--ui-dist':
        args.uiDist = value;
        break;
      case '--out':
        args.out = value;
        break;
      case '--tested-sha':
        args.testedSha = value;
        break;
      case '--workflow-run-url':
        args.workflowRunUrl = value;
        break;
      default:
        throw new Error(`未知参数：${key}`);
    }
  }
  if (!args.tag || !args.version || !args.uiDist || !args.out) {
    throw new Error('缺少必填参数：--tag --version --ui-dist --out');
  }
  assertReleaseTag(args.tag, args.version);
  if (args.testedSha && !/^[0-9a-f]{40}$/.test(args.testedSha)) {
    throw new Error(`--tested-sha 必须是 40 位小写 hex：${args.testedSha}`);
  }
  return args;
}

export function collectArtifactMetadata(outDir, exclude = []) {
  const excluded = new Set(exclude);
  return readdirSync(outDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !excluded.has(entry.name))
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const file = join(outDir, name);
      return { name, size: statSync(file).size, sha256: sha256File(file) };
    });
}

export function writeChecksumFile(outDir, entries) {
  const names = entries ?? collectArtifactMetadata(outDir, ['SHA256SUMS']);
  writeFileSync(join(outDir, 'SHA256SUMS'), formatChecksums(names), 'utf8');
  return names;
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function runNpm(args, cwd) {
  const npmBin = process.env.MAHARNESS_NPM_BIN || (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const result = spawnSync(npmBin, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(`npm ${args.join(' ')} 失败（exit=${result.status}）：\n${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function generateSbom(repoRoot, scope, cwdRel, outFile, version) {
  // --package-lock-only 直接从 lockfile 生成生产依赖清单，不要求构建机已安装 node_modules。
  const stdout = runNpm(
    ['sbom', '--omit=dev', '--sbom-format=cyclonedx', '--package-lock-only'],
    join(repoRoot, cwdRel),
  );
  const parsed = JSON.parse(stdout);
  if (parsed.bomFormat !== 'CycloneDX') {
    throw new Error(`${scope} SBOM 输出不是 CycloneDX JSON`);
  }
  writeFileSync(outFile, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  return `${scope} SBOM 已生成（version=${version}）`;
}

function resolveUiDistDir(inputDir) {
  const root = resolve(inputDir);
  if (!existsSync(root)) throw new Error(`UI 产物目录不存在：${root}`);
  if (existsSync(join(root, 'index.html'))) return root;
  // artifact 下载可能保留目录层级（如 web-agent/ui/dist），按最短路径向下查找。
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift();
    if (depth > 5) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    if (entries.some((entry) => entry.isFile() && entry.name === 'index.html')) return dir;
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) {
        queue.push({ dir: join(dir, entry.name), depth: depth + 1 });
      }
    }
  }
  throw new Error(`UI 产物目录未找到 index.html：${root}`);
}

export async function buildReleaseAssets(options, repoRoot = REPO_ROOT) {
  const { tag, version, uiDist, out, testedSha, workflowRunUrl, sbom } = options;
  assertReleaseTag(tag, version);

  const outDir = resolve(repoRoot, out);
  if (outDir === resolve(repoRoot) || outDir === resolve('/')) {
    throw new Error(`拒绝清空危险输出目录：${outDir}`);
  }
  const uiDistDir = resolveUiDistDir(resolve(repoRoot, uiDist));
  if (!readFileSync(join(uiDistDir, 'index.html'), 'utf8').includes('<html')) {
    throw new Error(`UI 产物目录缺少有效 index.html：${uiDistDir}`);
  }

  const pkg = JSON.parse(readFileSync(join(repoRoot, 'web-agent/package.json'), 'utf8'));
  if (pkg.version !== version) {
    throw new Error(`web-agent/package.json 版本 ${pkg.version} 与发布版本 ${version} 不一致`);
  }

  let releaseCommit;
  try {
    releaseCommit = git(['rev-parse', '--verify', `refs/tags/${tag}^{commit}`], repoRoot);
  } catch {
    throw new Error(`Git tag 不存在：${tag}`);
  }
  const headCommit = git(['rev-parse', 'HEAD'], repoRoot);
  if (headCommit !== releaseCommit) {
    throw new Error(`HEAD(${headCommit}) 与发布 tag ${tag}(${releaseCommit}) 不一致，拒绝生成资产`);
  }

  let previousTag = null;
  try {
    previousTag = git(['describe', '--tags', '--abbrev=0', `${tag}^`], repoRoot) || null;
  } catch {
    previousTag = null;
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const sourceArchive = join(outDir, `maharness-${version}.tar.gz`);
  git(
    ['archive', '--format=tar.gz', `--prefix=maharness-${version}/`, `-o`, sourceArchive, tag],
    repoRoot,
  );

  const uiArchive = join(outDir, `maharness-${version}-ui.tar.gz`);
  const uiEntries = readdirSync(uiDistDir);
  if (uiEntries.length === 0) throw new Error(`UI 产物目录为空：${uiDistDir}`);
  await tar.c(
    {
      gzip: true,
      file: uiArchive,
      cwd: uiDistDir,
      prefix: `maharness-${version}-ui`,
      portable: true,
    },
    uiEntries,
  );

  if (sbom) {
    generateSbom(
      repoRoot,
      'server',
      'web-agent',
      join(outDir, `maharness-${version}-sbom-server.cdx.json`),
      version,
    );
    generateSbom(
      repoRoot,
      'ui',
      'web-agent/ui',
      join(outDir, `maharness-${version}-sbom-ui.cdx.json`),
      version,
    );
  }

  const artifacts = collectArtifactMetadata(outDir, ['RELEASE.json', 'SHA256SUMS']);
  const manifest = {
    schemaVersion: 1,
    project: 'maharness',
    version,
    tag,
    branch: 'maharness',
    releaseCommit,
    testedCommit: testedSha || releaseCommit,
    previousTag,
    node: process.version,
    nodeEngine: pkg.engines?.node ?? null,
    workflowRunUrl: workflowRunUrl || null,
    generatedAt: new Date().toISOString(),
    artifacts,
  };
  writeFileSync(join(outDir, 'RELEASE.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const checksumEntries = writeChecksumFile(outDir);
  return { outDir, manifest, checksumEntries };
}

async function main() {
  const options = parseBuildArgs(process.argv.slice(2));
  const { outDir, manifest, checksumEntries } = await buildReleaseAssets(options);
  console.log(`Release 资产已生成：${outDir}`);
  console.log(`版本：${manifest.tag}（commit ${manifest.releaseCommit}，tested ${manifest.testedCommit}）`);
  for (const name of checksumEntries.map((entry) => entry.name)) {
    console.log(`- ${name}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}