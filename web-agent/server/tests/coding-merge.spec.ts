/** CodingSession v2：合并回基准分支（审批绑定、主工作区保护、冲突回滚）与清理会话。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventBus } from '../../kernel/bus';
import { createSecretBox } from '../../kernel/secret-box';
import { Store } from '../db';
import { CardsService } from '../cards/cards-service';
import { CodingService } from '../coding/coding-service';
import { CodingError } from '../coding/errors';
import { executeMerge } from '../coding/coding-merge';
import { GitWorkspace } from '../coding/git-workspace';

function runGit(args: string[], cwd?: string) {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@local',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@local',
  };
  const result = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function createEnv() {
  const root = mkdtempSync(join(tmpdir(), 'mh-coding-merge-'));
  const dataDir = join(root, 'data');
  const repo = join(root, 'repo');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(repo, { recursive: true });
  runGit(['init', '-b', 'main'], repo);
  writeFileSync(join(repo, 'README.md'), '# demo\n', 'utf8');
  runGit(['add', '-A'], repo);
  runGit(['commit', '-m', 'init'], repo);
  const store = new Store(join(dataDir, 'agent.db'));
  const workspace = store.addWorkspace(repo, 'demo');
  const bus = new EventBus();
  const secrets = createSecretBox();
  secrets.configure(randomBytes(32));
  const kernel = {
    rootDir: root,
    paths: { data: dataDir },
    bus,
    secrets,
    config: { get: <T>(_key: string, fallback?: T): T => fallback as T },
    plugins: { resolveService: () => undefined, capabilities: () => [] },
  };
  const cards = new CardsService(kernel as never, store);
  const coding = new CodingService(kernel as never, store, cards);
  const cleanup = () => {
    cards.dispose();
    store.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { root, repo, store, workspace, cards, coding, cleanup };
}

function sessionWithChange(ctx: ReturnType<typeof createEnv>, file: string, content: string) {
  const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '合并测试' });
  const round = ctx.coding.startRound('default', session.id, { objective: `edit ${file}` });
  writeFileSync(join(session.worktreePath, file), content, 'utf8');
  const finished = ctx.coding.finishRound('default', session.id, round.id);
  assert.equal(finished.status, 'completed');
  return ctx.coding.getSession('default', session.id);
}

function isCodingError(code: string) {
  return (error: unknown) => error instanceof CodingError && error.code === code;
}

test('merge 审批：批准后以 --no-ff 合并回 main、会话标记 merged、可查看 diff 且禁止再开轮次', async () => {
  const ctx = createEnv();
  try {
    const session = sessionWithChange(ctx, 'feature.txt', 'hello\n');
    const pending = ctx.coding.requestAction('default', session.id, 'merge', {});
    assert.match(pending.card.title, /合并回 main/);
    const payload = pending.card.payload as { action: string; targetBaseSha?: string; headSha: string; digest: string };
    assert.equal(payload.action, 'merge');
    assert.equal(payload.targetBaseSha, session.baseSha);
    assert.equal(payload.headSha, session.headSha);
    assert.match(payload.digest, /^[a-f0-9]{64}$/);
    ctx.cards.respond('default', pending.cardId, { approved: true, idempotencyKey: 'merge-ok' });
    const done = await ctx.coding.waitAction(pending.cardId);
    assert.equal(done?.status, 'executed');
    assert.equal(done?.result?.action, 'merge');
    assert.equal(done?.result?.baseBranch, 'main');
    assert.equal(done?.result?.targetBaseSha, session.baseSha);
    const mainHead = runGit(['rev-parse', 'HEAD'], ctx.repo);
    assert.equal(done?.result?.mergedSha, mainHead);
    assert.equal(runGit(['rev-list', '--parents', '-n', '1', 'HEAD'], ctx.repo).split(' ').length, 3, '应为双亲合并提交');
    assert.equal(existsSync(join(ctx.repo, 'feature.txt')), true);
    assert.equal(ctx.coding.getSession('default', session.id).status, 'merged');
    const diff = ctx.coding.getDiff('default', session.id);
    assert.equal(diff.files[0].path, 'feature.txt');
    assert.throws(() => ctx.coding.startRound('default', session.id, { objective: '再改' }), isCodingError('CODING_SESSION_CLOSED'));
    assert.throws(() => ctx.coding.requestAction('default', session.id, 'merge', {}), isCodingError('CODING_SESSION_CLOSED'));

    assert.throws(() => ctx.coding.cleanupSession('default', session.id, 'wrong-branch'), isCodingError('CONFIRM_REQUIRED'));
    const cleaned = ctx.coding.cleanupSession('default', session.id, session.branch);
    assert.equal(cleaned.status, 'deleted');
    assert.equal(existsSync(session.worktreePath), false);
    const branch = spawnSync('git', ['-C', ctx.repo, 'show-ref', '--verify', `refs/heads/${session.branch}`]);
    assert.notEqual(branch.status, 0, '清理后应删除本地分支');
    assert.equal(ctx.coding.cleanupSession('default', session.id, session.branch).status, 'deleted', '重复清理应幂等');
  } finally {
    ctx.cleanup();
  }
});

test('merge 安全边界：主工作区脏/分支不符提前拒绝；基准移动或审批后代码变化则过期失败', async () => {
  const ctx = createEnv();
  try {
    const session = sessionWithChange(ctx, 'safe.txt', 'v1\n');
    writeFileSync(join(ctx.repo, 'dirty.txt'), 'dirty\n', 'utf8');
    assert.throws(() => ctx.coding.requestAction('default', session.id, 'merge', {}), isCodingError('MAIN_WORKSPACE_DIRTY'));
    runGit(['clean', '-fd'], ctx.repo);

    runGit(['checkout', '-b', 'other'], ctx.repo);
    assert.throws(() => ctx.coding.requestAction('default', session.id, 'merge', {}), isCodingError('BASE_BRANCH_NOT_CHECKED_OUT'));
    runGit(['checkout', 'main'], ctx.repo);

    const pending = ctx.coding.requestAction('default', session.id, 'merge', {});
    writeFileSync(join(ctx.repo, 'moved.txt'), 'base moved\n', 'utf8');
    runGit(['add', '-A'], ctx.repo);
    runGit(['commit', '-m', 'base moved'], ctx.repo);
    const movedHead = runGit(['rev-parse', 'HEAD'], ctx.repo);
    ctx.cards.respond('default', pending.cardId, { approved: true, idempotencyKey: 'merge-moved' });
    const moved = await ctx.coding.waitAction(pending.cardId);
    assert.equal(moved?.status, 'failed');
    assert.match(moved?.error ?? '', /基准分支已更新/);
    assert.equal(runGit(['rev-parse', 'HEAD'], ctx.repo), movedHead, '基准移动后不得触碰主工作区');
    assert.equal(existsSync(join(ctx.repo, 'safe.txt')), false);
    assert.equal(ctx.coding.getSession('default', session.id).status, 'active');

    const pendingAgain = ctx.coding.requestAction('default', session.id, 'merge', {});
    const round = ctx.coding.startRound('default', session.id, { objective: '再加一笔' });
    writeFileSync(join(session.worktreePath, 'safe.txt'), 'v2\n', 'utf8');
    ctx.coding.finishRound('default', session.id, round.id);
    ctx.cards.respond('default', pendingAgain.cardId, { approved: true, idempotencyKey: 'merge-stale' });
    const stale = await ctx.coding.waitAction(pendingAgain.cardId);
    assert.equal(stale?.status, 'failed');
    assert.match(stale?.error ?? '', /变更已过期，请重新审阅/);
    assert.equal(runGit(['rev-parse', 'HEAD'], ctx.repo), movedHead);
  } finally {
    ctx.cleanup();
  }
});

test('merge 冲突：发起前预检显式返回冲突文件；执行阶段兜底中止合并并回滚主工作区，保留会话可重试', async () => {
  const ctx = createEnv();
  try {
    const session = sessionWithChange(ctx, 'shared.txt', 'from session\n');
    writeFileSync(join(ctx.repo, 'shared.txt'), 'from main\n', 'utf8');
    runGit(['add', '-A'], ctx.repo);
    runGit(['commit', '-m', 'main edit'], ctx.repo);
    const mainHead = runGit(['rev-parse', 'HEAD'], ctx.repo);
    assert.throws(
      () => ctx.coding.requestAction('default', session.id, 'merge', {}),
      (error: unknown) => {
        if (!(error instanceof CodingError) || error.code !== 'MERGE_CONFLICT') return false;
        const conflicts = error.details?.conflicts;
        return Array.isArray(conflicts) && conflicts.includes('shared.txt');
      },
    );
    assert.equal(runGit(['rev-parse', 'HEAD'], ctx.repo), mainHead, '预检不得触碰主分支');
    assert.equal(runGit(['status', '--porcelain'], ctx.repo), '', '预检不得弄脏主工作区');

    // 执行阶段兜底（例如基准在审批后竞争更新或旧 git 不支持 merge-tree）：结构化冲突结果 + 中止回滚。
    const state = ctx.coding.getDiff('default', session.id);
    const git = new GitWorkspace(join(ctx.root, 'data', 'coding'), join(ctx.root, 'data', 'coding', '.nohooks'));
    const outcome = executeMerge(
      { git, store: ctx.store, vault: ctx.cards.getVault(), fetchImpl: fetch },
      session,
      {
        action: 'merge',
        tenantId: 'default',
        codingSessionId: session.id,
        branch: session.branch,
        headSha: state.headSha,
        digest: state.digest,
        baseBranch: 'main',
        targetBaseSha: mainHead,
        remote: 'origin',
        tokenRef: 'github.token',
      },
      state,
    );
    assert.equal(outcome.status, 'failed');
    assert.match(outcome.error ?? '', /合并冲突.*shared\.txt/);
    assert.equal(outcome.result?.failure, 'merge_conflict');
    assert.deepEqual(outcome.result?.conflicts, ['shared.txt']);
    assert.equal(runGit(['rev-parse', 'HEAD'], ctx.repo), mainHead, '冲突后主分支头不得变化');
    assert.equal(runGit(['status', '--porcelain'], ctx.repo), '', '冲突后主工作区应恢复干净');
    const mergeHead = spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: ctx.repo });
    assert.notEqual(mergeHead.status, 0, '不应残留 MERGE_HEAD');
    assert.equal(ctx.coding.getSession('default', session.id).status, 'active');
    const round = ctx.coding.startRound('default', session.id, { objective: '运行中' });
    assert.throws(() => ctx.coding.cleanupSession('default', session.id, session.branch), isCodingError('ROUND_RUNNING'));
    ctx.coding.cancelRound('default', session.id, round.id);
    assert.equal(ctx.coding.cleanupSession('default', session.id, session.branch).status, 'deleted');
  } finally {
    ctx.cleanup();
  }
});
