#!/usr/bin/env node
/**
 * 安全回滚：将工作树恢复到目标 release tag，但保留版本历史与工程自动化基础设施。
 *
 * 原则：
 * - 不 force-push、不删除 tag/Release；回滚通过新增一条 `revert:` 提交完成，审计链完整。
 * - 保留 CHANGELOG.md（发布历史）与 .github/.release/release.config.mjs（自动化基础设施），
 *   避免回滚到旧 tag 时把发布/回滚/监控体系本身删掉。
 * - 推送后由 GitHub Actions 触发 CI 全量门禁；CI 绿灯后 release.yml 自动发布下一个 patch。
 */
import { appendFileSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSemver, SEMVER_RE } from './lib/release-utils.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const PROTECTED_PATHS = ['.github', '.release', 'release.config.mjs', 'CHANGELOG.md'];

export function parseRollbackArgs(argv) {
  const args = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--dry-run') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('--dry-run 需要 true/false');
      args.dryRun = value === 'true' || value === '1';
      if (!['true', 'false', '1', '0'].includes(value)) throw new Error(`--dry-run 非法值：${value}`);
      i += 1;
      continue;
    }
    if (!key.startsWith('--')) throw new Error(`未知参数：${key}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`参数缺少值：${key}`);
    i += 1;
    switch (key) {
      case '--target':
        args.target = value;
        break;
      case '--reason':
        args.reason = value;
        break;
      case '--run-url':
        args.runUrl = value;
        break;
      default:
        throw new Error(`未知参数：${key}`);
    }
  }
  if (!args.target) throw new Error('缺少 --target <vX.Y.Z>');
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(args.target)) {
    throw new Error(`目标 tag 必须是 vX.Y.Z：${args.target}`);
  }
  assertSemver(args.target.slice(1), 'targetTagVersion');
  if (!args.reason || !args.reason.trim()) throw new Error('缺少 --reason <回滚原因>');
  args.reason = args.reason.trim();
  return args;
}

export function buildRollbackCommitMessage({ target, reason, previousHead, commits, runUrl }) {
  const commitLines = commits.length > 0 ? commits.map((line) => `- ${line}`).join('\n') : '- （无）';
  return [
    `revert: 回滚至 ${target}`,
    '',
    `原因：${reason}`,
    `回滚前 HEAD：${previousHead}`,
    `回滚提交数：${commits.length}`,
    '被回滚提交：',
    commitLines,
    runUrl ? `执行工作流：${runUrl}` : '执行工作流：manual',
  ].join('\n');
}

function appendSummary(lines) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

function runGit(args, cwd, input) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
  return result;
}

function gitOrThrow(args, cwd, input) {
  const result = runGit(args, cwd, input);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} 失败：\n${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

export function performRollback(args, repoRoot = REPO_ROOT) {
  if (!existsSync(join(repoRoot, '.git'))) throw new Error(`不是 git 仓库：${repoRoot}`);
  const status = gitOrThrow(['status', '--porcelain'], repoRoot);
  if (status) throw new Error(`工作区不干净，拒绝回滚：\n${status}`);

  const targetCommit = (() => {
    const result = runGit(['rev-parse', '--verify', `refs/tags/${args.target}^{commit}`], repoRoot);
    if (result.status !== 0) throw new Error(`目标 tag 不存在：${args.target}`);
    return result.stdout.trim();
  })();
  const head = gitOrThrow(['rev-parse', 'HEAD'], repoRoot);
  if (targetCommit === head) {
    throw new Error(`当前 HEAD 已等于目标 tag ${args.target}，无需回滚`);
  }
  const ancestor = runGit(['merge-base', '--is-ancestor', targetCommit, head], repoRoot);
  if (ancestor.status !== 0) {
    throw new Error(`目标 tag ${args.target} 不是当前 HEAD 的祖先，拒绝回滚到无关历史`);
  }

  const commitsOutput = gitOrThrow(['log', '--format=%h%x09%s', `${args.target}..HEAD`], repoRoot);
  const commits = commitsOutput ? commitsOutput.split('\n') : [];
  if (commits.length === 0) throw new Error(`${args.target}..HEAD 之间没有可回滚提交`);

  if (args.dryRun) {
    const diffStat = gitOrThrow(['diff', '--stat', `${targetCommit}..HEAD`], repoRoot);
    const lines = [
      '## 回滚演练（dry-run，未修改仓库）',
      `- 目标 tag：${args.target}（${targetCommit}）`,
      `- 当前 HEAD：${head}`,
      `- 将回滚提交数：${commits.length}`,
      `- 原因：${args.reason}`,
      `- 保留基础设施路径：${PROTECTED_PATHS.join('、')}`,
      '',
      '```text',
      diffStat,
      '```',
    ];
    console.log(lines.join('\n'));
    appendSummary(lines);
    return { dryRun: true, target: args.target, head, commits };
  }

  // 精确恢复 tracked 文件到目标 tag（删除目标 tag 中不存在的后续新增文件）。
  gitOrThrow(['read-tree', '-u', '--reset', targetCommit], repoRoot);

  // 恢复自动化基础设施与发布历史，防止回滚旧 tag 时把发布体系一起撤回。
  for (const relPath of PROTECTED_PATHS) {
    rmSync(join(repoRoot, relPath), { recursive: true, force: true });
  }
  gitOrThrow(['checkout', 'HEAD', '--', ...PROTECTED_PATHS], repoRoot);
  gitOrThrow(['add', '-A'], repoRoot);

  const stagedCheck = runGit(['diff', '--cached', '--quiet'], repoRoot);
  if (stagedCheck.status === 0) {
    throw new Error('回滚后工作树与当前 HEAD 无差异（可能目标 tag 已包含全部变更）');
  }

  const message = buildRollbackCommitMessage({
    target: args.target,
    reason: args.reason,
    previousHead: head,
    commits,
    runUrl: args.runUrl,
  });
  gitOrThrow(['commit', '-m', message], repoRoot);
  const newHead = gitOrThrow(['rev-parse', 'HEAD'], repoRoot);
  gitOrThrow(['push', 'origin', 'HEAD:maharness'], repoRoot);

  const lines = [
    '## 回滚提交已创建并推送',
    `- 目标 tag：${args.target}`,
    `- 回滚前 HEAD：${head}`,
    `- 新回滚提交：${newHead}`,
    `- 回滚提交数：${commits.length}`,
    `- 原因：${args.reason}`,
    '- 后续：CI 全量门禁通过后 release.yml 自动发布下一个 patch 版本',
  ];
  console.log(lines.join('\n'));
  appendSummary(lines);
  return { dryRun: false, target: args.target, head, newHead, commits };
}

try {
  if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = parseRollbackArgs(process.argv.slice(2));
    performRollback(args);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}