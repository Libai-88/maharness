import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventBus } from '../../kernel/bus';
import { createSecretBox } from '../../kernel/secret-box';
import { Store } from '../db';
import { CardsService } from '../cards/cards-service';
import { CodingService } from '../coding/coding-service';
import { GitWorkspace } from '../coding/git-workspace';
import { CodingError } from '../coding/errors';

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
  const root = mkdtempSync(join(tmpdir(), 'mh-coding-'));
  const dataDir = join(root, 'data');
  const repo = join(root, 'repo');
  const remote = join(root, 'remote.git');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(repo, { recursive: true });
  runGit(['init', '-b', 'main'], repo);
  writeFileSync(join(repo, 'README.md'), '# demo\n', 'utf8');
  runGit(['add', '-A'], repo);
  runGit(['commit', '-m', 'init'], repo);
  runGit(['init', '--bare', remote], root);

  const store = new Store(join(dataDir, 'agent.db'));
  const workspace = store.addWorkspace(repo, 'demo');
  const bus = new EventBus();
  const secrets = createSecretBox();
  secrets.configure(randomBytes(32));
  const state: {
    localEngine?: (id: string, req: Record<string, unknown>) => Promise<unknown>;
    fetchImpl?: typeof fetch;
  } = {};
  const kernel = {
    rootDir: root,
    paths: { data: dataDir },
    bus,
    secrets,
    config: { get: <T>(_key: string, fallback?: T): T => fallback as T },
    plugins: {
      resolveService: (key: string) => {
        if (key === 'service:local-engines' && state.localEngine) return { run: state.localEngine };
        return undefined;
      },
      capabilities: () => [],
    },
  };
  const cards = new CardsService(kernel as never, store);
  const fetchImpl: typeof fetch = (input, init) => {
    if (!state.fetchImpl) return Promise.reject(new Error('fetch not mocked'));
    return state.fetchImpl(input, init);
  };
  const coding = new CodingService(kernel as never, store, cards, { fetchImpl });
  const cleanup = () => {
    cards.dispose();
    store.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { root, dataDir, repo, remote, store, workspace, cards, coding, state, cleanup };
}

function roundWithEdit(ctx: ReturnType<typeof createEnv>, title: string, file: string, content: string) {
  const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title });
  const round = ctx.coding.startRound('default', session.id, { objective: `edit ${file}` });
  writeFileSync(join(session.worktreePath, file), content, 'utf8');
  const finished = ctx.coding.finishRound('default', session.id, round.id);
  assert.equal(finished.status, 'completed');
  return { session: ctx.coding.getSession('default', session.id), round: finished };
}

describe('CodingSession v1：持久 worktree、轮次提交与审批执行', () => {
  test('创建持久 worktree：路径在 data/coding 下，.git 只读普通文件，原仓库工作树不受影响', () => {
    const ctx = createEnv();
    try {
      const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '首会话' });
      assert.match(session.id, /^cs_[a-z0-9]{16}$/);
      assert.equal(session.branch, `maharness/coding-${session.id}`);
      assert.ok(session.worktreePath.startsWith(join(ctx.dataDir, 'coding', session.id)));
      assert.ok(existsSync(session.worktreePath));
      const gitFile = join(session.worktreePath, '.git');
      const stat = lstatSync(gitFile);
      assert.equal(stat.isFile(), true);
      assert.equal(stat.isSymbolicLink(), false);
      assert.equal(stat.mode & 0o222, 0, '.git 文件必须只读');
      assert.match(readFileSync(gitFile, 'utf8'), /^gitdir: /);
      assert.equal(runGit(['branch', '--show-current'], ctx.repo), 'main');
      assert.equal(runGit(['status', '--porcelain'], ctx.repo), '');
      assert.equal(runGit(['rev-parse', 'HEAD'], session.worktreePath), session.baseSha);
      const diff = ctx.coding.getDiff('default', session.id);
      assert.equal(diff.filesChanged, 0);
      assert.equal(diff.dirtyFiles, 0);
    } finally {
      ctx.cleanup();
    }
  });

  test('宿主轮次：start → 编辑 worktree → finish 产生 commit/digest/changeId；空轮次 no_changes', () => {
    const ctx = createEnv();
    try {
      const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '轮次测试' });
      const round = ctx.coding.startRound('default', session.id, { objective: '新增 feature 文件' });
      assert.equal(round.status, 'running');
      writeFileSync(join(session.worktreePath, 'feature.txt'), 'hello\n', 'utf8');
      const finished = ctx.coding.finishRound('default', session.id, round.id, { summary: '加入 feature' });
      assert.equal(finished.status, 'completed');
      assert.match(finished.commitSha ?? '', /^[a-f0-9]{40}$/);
      assert.match(finished.digest ?? '', /^[a-f0-9]{64}$/);
      assert.match(finished.changeId ?? '', /^chg_[a-f0-9]{20}$/);
      assert.equal(finished.filesChanged, 1);
      assert.equal(finished.summary, '加入 feature');
      const updated = ctx.coding.getSession('default', session.id);
      assert.equal(updated.headSha, finished.commitSha);
      assert.notEqual(updated.headSha, session.baseSha);
      const diff = ctx.coding.getDiff('default', session.id);
      assert.equal(diff.files[0].path, 'feature.txt');
      assert.match(diff.text, /\+hello/);
      assert.equal(diff.dirtyFiles, 0);
      const rounds = ctx.coding.getRounds('default', session.id);
      assert.equal(rounds.length, 1);

      const emptyRound = ctx.coding.startRound('default', session.id, { objective: '什么都不改' });
      const empty = ctx.coding.finishRound('default', session.id, emptyRound.id);
      assert.equal(empty.status, 'no_changes');
      assert.equal(empty.filesChanged, 0);
    } finally {
      ctx.cleanup();
    }
  });

  test('本地引擎轮次：经 service:local-engines 在 worktree 内运行，成功后自动提交，失败回滚', async () => {
    const ctx = createEnv();
    try {
      const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '引擎轮次' });
      ctx.state.localEngine = async (id, req) => {
        assert.equal(id, 'fake-engine');
        assert.equal(req.mode, 'write');
        assert.equal(req.workspace, session.worktreePath);
        writeFileSync(join(session.worktreePath, 'engine.txt'), 'from engine\n', 'utf8');
        return { ok: true, answer: '已添加 engine.txt' };
      };
      const started = ctx.coding.startRound('default', session.id, { objective: 'engine write', engineId: 'fake-engine' });
      const done = await ctx.coding.waitRound(started.id);
      assert.equal(done?.status, 'completed');
      assert.equal(done?.agent, 'fake-engine');
      assert.equal(done?.filesChanged, 1);
      assert.equal(done?.summary, '已添加 engine.txt');
      assert.equal(runGit(['rev-parse', 'HEAD'], session.worktreePath), done?.commitSha);

      const before = ctx.coding.getSession('default', session.id).headSha;
      ctx.state.localEngine = async () => {
        writeFileSync(join(session.worktreePath, 'broken.txt'), 'bad\n', 'utf8');
        return { ok: false, failure: 'nonzero_exit', error: '引擎退出码 1' };
      };
      const failedStart = ctx.coding.startRound('default', session.id, { objective: '会失败', engineId: 'fake-engine' });
      const failed = await ctx.coding.waitRound(failedStart.id);
      assert.equal(failed?.status, 'failed');
      assert.match(failed?.error ?? '', /引擎退出码 1/);
      assert.equal(ctx.coding.getSession('default', session.id).headSha, before);
      assert.equal(existsSync(join(session.worktreePath, 'broken.txt')), false);
      assert.deepEqual(
        ctx.coding.getDiff('default', session.id).files.map((f) => f.path),
        ['engine.txt'],
      );
    } finally {
      ctx.cleanup();
    }
  });

  test('push 审批：拒绝不推送；批准后推送成功；审批后代码变化则过期拒绝且不改变远端', async () => {
    const ctx = createEnv();
    try {
      runGit(['remote', 'add', 'origin', ctx.remote], ctx.repo);
      const { session } = roundWithEdit(ctx, 'push 测试', 'push.txt', 'v1\n');
      const rejected = ctx.coding.requestAction('default', session.id, 'push', {});
      assert.equal(rejected.card.status, 'pending');
      assert.equal((rejected.card.payload as { action: string }).action, 'push');
      assert.equal((rejected.card.payload as { headSha: string }).headSha, session.headSha);
      const rejectRes = ctx.cards.respond('default', rejected.cardId, { approved: false, idempotencyKey: 'rej-1' });
      assert.equal(rejectRes.status, 200);
      const rejCard = await ctx.coding.waitAction(rejected.cardId);
      assert.equal(rejCard?.status, 'rejected');
      const remoteHas = spawnSync('git', ['--git-dir', ctx.remote, 'show-ref', '--verify', `refs/heads/${session.branch}`]);
      assert.notEqual(remoteHas.status, 0, '拒绝后不应推送');

      const accepted = ctx.coding.requestAction('default', session.id, 'push', {});
      const okRes = ctx.cards.respond('default', accepted.cardId, { approved: true, idempotencyKey: 'ok-1' });
      assert.equal(okRes.status, 200);
      const okCard = await ctx.coding.waitAction(accepted.cardId);
      assert.equal(okCard?.status, 'executed');
      assert.equal(okCard?.result?.action, 'push');
      const remoteSha = runGit(['--git-dir', ctx.remote, 'rev-parse', `refs/heads/${session.branch}`]);
      assert.equal(remoteSha, session.headSha);

      // 审批绑定后代码又变化：原审批卡执行必须失败（变更已过期），不能把未审阅的新提交推上去
      const extraRound = ctx.coding.startRound('default', session.id, { objective: '追加提交' });
      writeFileSync(join(session.worktreePath, 'push.txt'), 'v2\n', 'utf8');
      const extraFinished = ctx.coding.finishRound('default', session.id, extraRound.id);
      assert.equal(extraFinished.status, 'completed');
      const newHead = ctx.coding.getSession('default', session.id).headSha;
      assert.notEqual(newHead, session.headSha);

      const pending = ctx.coding.requestAction('default', session.id, 'push', {});
      assert.equal((pending.card.payload as { headSha: string }).headSha, newHead);
      const thirdRound = ctx.coding.startRound('default', session.id, { objective: '再次改动' });
      writeFileSync(join(session.worktreePath, 'push.txt'), 'v3\n', 'utf8');
      ctx.coding.finishRound('default', session.id, thirdRound.id);
      const afterStale = ctx.cards.respond('default', pending.cardId, { approved: true, idempotencyKey: 'stale-1' });
      assert.equal(afterStale.status, 200);
      const staleCard = await ctx.coding.waitAction(pending.cardId);
      assert.equal(staleCard?.status, 'failed');
      assert.match(staleCard?.error ?? '', /变更已过期，请重新审阅/);
      // 过期审批被拒绝时远端保持上一次已批准的提交（session.headSha），不会被未审阅的新提交推进
      assert.equal(runGit(['--git-dir', ctx.remote, 'rev-parse', `refs/heads/${session.branch}`]), session.headSha);
    } finally {
      ctx.cleanup();
    }
  });

  test('PR 审批：使用保管库 token 调用 GitHub API；缺少 token 时不执行', async () => {
    const ctx = createEnv();
    try {
      runGit(['remote', 'add', 'origin', 'https://github.com/acme/demo.git'], ctx.repo);
      const { session } = roundWithEdit(ctx, 'PR 测试', 'pr.txt', 'change\n');
      let calledUrl = '';
      let calledInit: RequestInit | undefined;
      ctx.state.fetchImpl = async (input, init) => {
        calledUrl = String(input);
        calledInit = init;
        return new Response(JSON.stringify({ number: 42, html_url: 'https://github.com/acme/demo/pull/42' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      };
      const missing = ctx.coding.requestAction('default', session.id, 'pr', { title: 'Add pr.txt', body: '详细说明' });
      ctx.cards.respond('default', missing.cardId, { approved: true, idempotencyKey: 'pr-no-token' });
      const failed = await ctx.coding.waitAction(missing.cardId);
      assert.equal(failed?.status, 'failed');
      assert.match(failed?.error ?? '', /没有 github\.token|GitHub 令牌/);
      assert.equal(calledUrl, '');

      ctx.cards.getVault().set('default', 'github.token', 'ghp_test_token_value_1234');
      const pending = ctx.coding.requestAction('default', session.id, 'pr', {
        title: 'Add pr.txt',
        body: '详细说明',
        baseBranch: 'main',
      });
      ctx.cards.respond('default', pending.cardId, { approved: true, idempotencyKey: 'pr-1' });
      const done = await ctx.coding.waitAction(pending.cardId);
      assert.equal(done?.status, 'executed');
      assert.equal(done?.result?.prNumber, 42);
      assert.equal(done?.result?.prUrl, 'https://github.com/acme/demo/pull/42');
      assert.equal(calledUrl, 'https://api.github.com/repos/acme/demo/pulls');
      assert.ok(calledInit?.headers);
      assert.equal((calledInit.headers as Record<string, string>).Authorization, 'Bearer ghp_test_token_value_1234');
      const sent = JSON.parse(String(calledInit.body)) as Record<string, string>;
      assert.equal(sent.head, session.branch);
      assert.equal(sent.base, 'main');
      assert.equal(sent.title, 'Add pr.txt');
    } finally {
      ctx.cleanup();
    }
  });

  test('delete_branch 审批：删除 worktree/本地分支（可选删除远端分支），会话关闭', async () => {
    const ctx = createEnv();
    try {
      runGit(['remote', 'add', 'origin', ctx.remote], ctx.repo);
      const { session } = roundWithEdit(ctx, '删除测试', 'del.txt', 'x\n');
      const pushCard = ctx.coding.requestAction('default', session.id, 'push', {});
      ctx.cards.respond('default', pushCard.cardId, { approved: true, idempotencyKey: 'push-before-del' });
      assert.equal((await ctx.coding.waitAction(pushCard.cardId))?.status, 'executed');

      const del = ctx.coding.requestAction('default', session.id, 'delete_branch', { deleteRemote: true });
      assert.equal((del.card.payload as { deleteRemote?: boolean }).deleteRemote, true);
      ctx.cards.respond('default', del.cardId, { approved: true, idempotencyKey: 'del-1' });
      const done = await ctx.coding.waitAction(del.cardId);
      assert.equal(done?.status, 'executed');
      assert.equal(done?.result?.deleted, true);
      assert.equal(done?.result?.remoteDeleted, true);
      assert.equal(existsSync(session.worktreePath), false);
      assert.equal(ctx.coding.getSession('default', session.id).status, 'deleted');
      const localBranch = spawnSync('git', ['-C', ctx.repo, 'show-ref', '--verify', `refs/heads/${session.branch}`]);
      assert.notEqual(localBranch.status, 0);
      const remoteBranch = spawnSync('git', ['--git-dir', ctx.remote, 'show-ref', '--verify', `refs/heads/${session.branch}`]);
      assert.notEqual(remoteBranch.status, 0);
    } finally {
      ctx.cleanup();
    }
  });

  test('安全边界：.git 可写、.git 指向仓库外、junction/symlink 逃逸与路径错配均被拒绝', () => {
    const ctx = createEnv();
    try {
      const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '安全测试' });
      const round = ctx.coding.startRound('default', session.id, { objective: '改动' });
      writeFileSync(join(session.worktreePath, 'safe.txt'), 'ok\n', 'utf8');
      ctx.coding.finishRound('default', session.id, round.id);

      const gitFile = join(session.worktreePath, '.git');
      const original = readFileSync(gitFile, 'utf8');
      chmodSync(gitFile, 0o644);
      assert.throws(
        () => ctx.coding.getDiff('default', session.id),
        (error: unknown) => error instanceof CodingError && error.code === 'WORKTREE_GIT_WRITABLE',
      );

      const outside = join(ctx.root, 'outside-gitdir');
      mkdirSync(outside, { recursive: true });
      // Windows 下 .git 文件带隐藏属性，Node 直接覆盖隐藏文件会 EPERM，测试先去掉隐藏位
      if (process.platform === 'win32') spawnSync('attrib', ['-H', gitFile]);
      writeFileSync(gitFile, `gitdir: ${outside}\n`, 'utf8');
      chmodSync(gitFile, 0o444);
      assert.throws(
        () => ctx.coding.getDiff('default', session.id),
        (error: unknown) => error instanceof CodingError && error.code === 'WORKTREE_GIT_ESCAPE',
      );
      chmodSync(gitFile, 0o644);
      writeFileSync(gitFile, original, 'utf8');
      chmodSync(gitFile, 0o444);
      if (process.platform === 'win32') spawnSync('attrib', ['+H', gitFile]);

      const git = new GitWorkspace(join(ctx.dataDir, 'coding'), join(ctx.dataDir, 'coding', '.nohooks'));
      assert.throws(
        () => git.assertWorktree({ ...session, worktreePath: ctx.repo }),
        (error: unknown) => error instanceof CodingError && error.code === 'WORKTREE_PATH_MISMATCH',
      );

      // Windows 目录 junction / POSIX 目录 symlink：指向原仓库，必须被拒绝
      const backup = `${session.worktreePath}-backup`;
      renameSync(session.worktreePath, backup);
      let linked = false;
      try {
        symlinkSync(ctx.repo, session.worktreePath, process.platform === 'win32' ? 'junction' : 'dir');
        linked = true;
        assert.throws(
          () => ctx.coding.getDiff('default', session.id),
          (error: unknown) => error instanceof CodingError && error.code === 'WORKTREE_SYMLINK_ESCAPE',
        );
      } finally {
        if (linked) {
          try {
            rmSync(session.worktreePath, { recursive: false, force: true });
          } catch {
            /* junction 清理 */
          }
        }
        renameSync(backup, session.worktreePath);
      }
      assert.equal(ctx.coding.getDiff('default', session.id).filesChanged, 1);
    } finally {
      ctx.cleanup();
    }
  });
});
