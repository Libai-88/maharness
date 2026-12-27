#!/usr/bin/env node
/**
 * 校验 GitHub Release 完整性：
 * - SHA256SUMS 全量校验（缺失、篡改、未登记多余资产都会失败）
 * - RELEASE.json 与 tag/commit/分支历史一致
 * - 可选：gh attestation verify 校验 SLSA 构建来源证明
 *
 * 用法：
 *   node .release/verify-release.mjs --repo Libai-88/maharness --tag latest \
 *     [--verify-attestations] [--allow-empty]
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertReleaseTag,
  parseChecksums,
  verifyChecksums,
} from './lib/release-utils.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function parseVerifyArgs(argv) {
  const args = { repo: process.env.GITHUB_REPOSITORY || 'Libai-88/maharness', tag: 'latest' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--verify-attestations') {
      args.verifyAttestations = true;
      continue;
    }
    if (key === '--allow-empty') {
      args.allowEmpty = true;
      continue;
    }
    if (!key.startsWith('--')) throw new Error(`未知参数：${key}`);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`参数缺少值：${key}`);
    i += 1;
    if (key === '--repo') args.repo = value;
    else if (key === '--tag') args.tag = value;
    else throw new Error(`未知参数：${key}`);
  }
  return args;
}

export function validateReleaseManifest(
  manifest,
  { tag, version, expectedCommit, requireSbom = true },
) {
  const failures = [];
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('RELEASE.json 不是合法 JSON 对象');
  }
  assertReleaseTag(tag, version);
  if (manifest.version !== version) failures.push(`RELEASE.json version=${manifest.version} 与 ${version} 不一致`);
  if (manifest.tag !== tag) failures.push(`RELEASE.json tag=${manifest.tag} 与 ${tag} 不一致`);
  if (!/^[0-9a-f]{40}$/.test(String(manifest.releaseCommit))) {
    failures.push('RELEASE.json releaseCommit 非法');
  } else if (expectedCommit && manifest.releaseCommit !== expectedCommit) {
    failures.push(`releaseCommit ${manifest.releaseCommit} 与 tag 指向提交 ${expectedCommit} 不一致`);
  }
  if (!/^[0-9a-f]{40}$/.test(String(manifest.testedCommit))) {
    failures.push('RELEASE.json testedCommit 非法');
  }
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
    failures.push('RELEASE.json artifacts 为空');
  } else {
    const names = new Set(manifest.artifacts.map((entry) => entry?.name));
    const requiredArtifacts = [
      `maharness-${version}.tar.gz`,
      `maharness-${version}-ui.tar.gz`,
      ...(requireSbom
        ? [
            `maharness-${version}-sbom-server.cdx.json`,
            `maharness-${version}-sbom-ui.cdx.json`,
          ]
        : []),
    ];
    for (const required of requiredArtifacts) {
      if (!names.has(required)) failures.push(`RELEASE.json 缺少资产登记：${required}`);
    }
  }
  if (failures.length) throw new Error(`RELEASE.json 校验失败：\n- ${failures.join('\n- ')}`);
  return true;
}

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options });
  return result;
}

function git(args) {
  const result = run('git', args, { cwd: REPO_ROOT });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function getRelease(repo, tag, allowEmpty) {
  const args = ['release', 'view', '--repo', repo, '--json', 'tagName,isDraft,isPrerelease,url,assets'];
  if (tag !== 'latest') args.splice(2, 0, tag);
  const result = run('gh', args, { env: process.env });
  if (result.status !== 0) {
    const message = `${result.stderr || result.stdout}`.trim();
    if (allowEmpty && /release not found|not found/i.test(message)) return null;
    throw new Error(`读取 GitHub Release 失败：${message}`);
  }
  return JSON.parse(result.stdout);
}

export function main() {
  const args = parseVerifyArgs(process.argv.slice(2));
  const release = getRelease(args.repo, args.tag, args.allowEmpty);
  if (!release) {
    console.log('尚未发布任何 GitHub Release，按 --allow-empty 跳过完整性校验。');
    return { skipped: true };
  }
  if (release.isDraft) throw new Error(`Release ${release.tagName} 仍是 draft`);
  const tag = release.tagName;
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
    throw new Error(`Release tag 非预期格式：${tag}`);
  }
  const version = tag.slice(1);
  const releaseCommit = git(['rev-parse', '--verify', `refs/tags/${tag}^{commit}`]);

  const dir = mkdtempSync(join(tmpdir(), 'maharness-release-verify-'));
  try {
    const download = run(
      'gh',
      ['release', 'download', tag, '--repo', args.repo, '--dir', dir, '--clobber'],
      { env: process.env },
    );
    if (download.status !== 0) {
      throw new Error(`下载 Release 资产失败：${download.stderr || download.stdout}`);
    }
    const files = readdirSync(dir).filter((name) => !name.startsWith('.'));
    if (!files.includes('SHA256SUMS') || !files.includes('RELEASE.json')) {
      throw new Error('Release 缺少 SHA256SUMS 或 RELEASE.json');
    }
    const entries = parseChecksums(readFileSync(join(dir, 'SHA256SUMS'), 'utf8'));
    const checked = verifyChecksums(dir, entries, files);
    const manifest = JSON.parse(readFileSync(join(dir, 'RELEASE.json'), 'utf8'));
    validateReleaseManifest(manifest, { tag, version, expectedCommit: releaseCommit });

    if (manifest.testedCommit !== releaseCommit) {
      const ancestor = run('git', ['merge-base', '--is-ancestor', manifest.testedCommit, releaseCommit], {
        cwd: REPO_ROOT,
      });
      if (ancestor.status !== 0) {
        throw new Error(`testedCommit ${manifest.testedCommit} 不是发布提交的祖先`);
      }
    }
    const branchRef = run('git', ['rev-parse', '--verify', 'refs/remotes/origin/maharness'], { cwd: REPO_ROOT });
    if (branchRef.status === 0) {
      const reachable = run('git', ['merge-base', '--is-ancestor', releaseCommit, 'refs/remotes/origin/maharness'], {
        cwd: REPO_ROOT,
      });
      if (reachable.status !== 0) {
        throw new Error(`发布提交 ${releaseCommit} 不在 origin/maharness 历史中（不可追溯）`);
      }
    }

    if (args.verifyAttestations) {
      for (const file of entries.map((entry) => entry.name)) {
        const verify = run('gh', ['attestation', 'verify', join(dir, file), '--repo', args.repo], {
          env: process.env,
        });
        if (verify.status !== 0) {
          throw new Error(`来源证明校验失败 ${file}：${verify.stderr || verify.stdout}`);
        }
      }
    }

    const summary = [
      `Release 完整性校验通过：${tag}（${release.url}）`,
      `- commit：${releaseCommit}`,
      `- testedCommit：${manifest.testedCommit}`,
      `- 校验资产：${checked} 个（SHA256SUMS 全量一致）`,
      args.verifyAttestations ? `- SLSA 来源证明：${entries.length} 个资产全部通过` : '- SLSA 来源证明：未请求校验',
    ];
    console.log(summary.join('\n'));
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
    }
    return { tag, commit: releaseCommit, checked };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}