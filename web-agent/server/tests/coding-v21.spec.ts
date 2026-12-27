/** CodingSession 2.1：按轮次 diff/回滚、会话搜索、worktree 外部丢失安全清理与真实 HTTP 路由。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { EventBus } from '../../kernel/bus';
import { createSecretBox } from '../../kernel/secret-box';
import { Store } from '../db';
import { CardsService } from '../cards/cards-service';
import { CodingService } from '../coding/coding-service';
import { CodingError } from '../coding/errors';
import { registerCodingRoutes } from '../routes/coding';
import type { RouteDeps } from '../routes/shared';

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
  const root = mkdtempSync(join(tmpdir(), 'mh-coding-v21-'));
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
  return { root, dataDir, repo, store, workspace, cards, coding, kernel, cleanup };
}

function editRound(ctx: ReturnType<typeof createEnv>, sessionId: string, objective: string, edit: (worktree: string) => void) {
  const round = ctx.coding.startRound('default', sessionId, { objective });
  edit(ctx.coding.getSession('default', sessionId).worktreePath);
  const finished = ctx.coding.finishRound('default', sessionId, round.id);
  assert.equal(finished.status, 'completed');
  return finished;
}

function isCodingError(code: string) {
  return (error: unknown) => error instanceof CodingError && error.code === code;
}

test('按轮次 diff：每轮固定显示自己的变更，不影响整体审阅；无提交轮次明确报错', () => {
  const ctx = createEnv();
  try {
    const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '轮次 diff' });
    const first = editRound(ctx, session.id, '新增 a', (wt) => writeFileSync(join(wt, 'a.txt'), 'one\n', 'utf8'));
    const second = editRound(ctx, session.id, '修改 a 并新增 b', (wt) => {
      writeFileSync(join(wt, 'a.txt'), 'two\n', 'utf8');
      writeFileSync(join(wt, 'b.txt'), 'bee\n', 'utf8');
    });
    const d1 = ctx.coding.getRoundDiff('default', session.id, first.id);
    assert.equal(d1.baseSha, first.baseSha);
    assert.equal(d1.headSha, first.commitSha);
    assert.deepEqual(
      d1.files.map((file) => file.path),
      ['a.txt'],
    );
    assert.match(d1.text, /\+one/);
    assert.doesNotMatch(d1.text, /b\.txt/);
    const d2 = ctx.coding.getRoundDiff('default', session.id, second.id);
    assert.equal(d2.baseSha, first.commitSha);
    assert.deepEqual(d2.files.map((file) => file.path).sort(), ['a.txt', 'b.txt']);
    assert.match(d2.text, /-one/);
    assert.match(d2.text, /\+two/);
    assert.match(d2.text, /\+bee/);
    const overall = ctx.coding.getDiff('default', session.id);
    assert.equal(overall.filesChanged, 2);

    const empty = ctx.coding.startRound('default', session.id, { objective: '空轮次' });
    ctx.coding.finishRound('default', session.id, empty.id);
    assert.throws(() => ctx.coding.getRoundDiff('default', session.id, empty.id), isCodingError('ROUND_NO_DIFF'));
    const running = ctx.coding.startRound('default', session.id, { objective: '运行中' });
    assert.throws(() => ctx.coding.getRoundDiff('default', session.id, running.id), isCodingError('ROUND_NO_DIFF'));
    ctx.coding.cancelRound('default', session.id, running.id);
  } finally {
    ctx.cleanup();
  }
});

test('轮次回滚：需显式确认与干净工作树；撤销本轮及之后提交并把轮次标记 rolled_back，历史 diff 仍可查看', () => {
  const ctx = createEnv();
  try {
    const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '回滚测试' });
    const first = editRound(ctx, session.id, '新增 a', (wt) => writeFileSync(join(wt, 'a.txt'), 'one\n', 'utf8'));
    const second = editRound(ctx, session.id, '修改 a 并新增 b', (wt) => {
      writeFileSync(join(wt, 'a.txt'), 'two\n', 'utf8');
      writeFileSync(join(wt, 'b.txt'), 'bee\n', 'utf8');
    });
    assert.throws(() => ctx.coding.rollbackRound('default', session.id, second.id, false), isCodingError('CONFIRM_REQUIRED'));
    const wt = session.worktreePath;
    writeFileSync(join(wt, 'dirty.txt'), 'uncommitted\n', 'utf8');
    assert.throws(() => ctx.coding.rollbackRound('default', session.id, second.id, true), isCodingError('WORKTREE_DIRTY'));
    rmSync(join(wt, 'dirty.txt'), { force: true });

    const rolled = ctx.coding.rollbackRound('default', session.id, second.id, true);
    assert.equal(rolled.round.status, 'rolled_back');
    assert.deepEqual(rolled.rolledBack, [second.id]);
    assert.equal(ctx.coding.getSession('default', session.id).headSha, first.commitSha);
    assert.equal(runGit(['rev-parse', 'HEAD'], wt), first.commitSha);
    assert.equal(existsSync(join(wt, 'b.txt')), false);
    const rounds = ctx.coding.getRounds('default', session.id);
    assert.equal(rounds.find((item) => item.id === first.id)?.status, 'completed');
    assert.equal(rounds.find((item) => item.id === second.id)?.status, 'rolled_back');
    const overall = ctx.coding.getDiff('default', session.id);
    assert.deepEqual(
      overall.files.map((file) => file.path),
      ['a.txt'],
    );
    assert.match(overall.text, /\+one/);
    const historyDiff = ctx.coding.getRoundDiff('default', session.id, second.id);
    assert.deepEqual(historyDiff.files.map((file) => file.path).sort(), ['a.txt', 'b.txt']);
    assert.throws(() => ctx.coding.rollbackRound('default', session.id, second.id, true), isCodingError('ROUND_NOT_ROLLBACKABLE'));
  } finally {
    ctx.cleanup();
  }
});

test('会话搜索与状态筛选：标题/分支/ID/路径/轮次目标摘要命中，大小写不敏感，排除已清理会话', () => {
  const ctx = createEnv();
  try {
    const alpha = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '修复登录重定向' });
    editRound(ctx, alpha.id, '优化登录页面的表单校验', (wt) => writeFileSync(join(wt, 'login.txt'), 'ok\n', 'utf8'));
    const beta = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: 'Add API docs' });
    const gamma = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '清理缓存' });
    ctx.store.coding.updateSession(beta.id, { status: 'merged', updatedAt: Date.now() + 10 });
    ctx.store.coding.updateSession(gamma.id, { status: 'deleted', updatedAt: Date.now() + 20 });

    assert.deepEqual(
      ctx.coding.listSessions('default', { q: '登录' }).map((item) => item.id),
      [alpha.id],
    );
    assert.deepEqual(
      ctx.coding.listSessions('default', { q: 'api' }).map((item) => item.id),
      [beta.id],
    );
    assert.deepEqual(
      ctx.coding.listSessions('default', { q: '表单校验' }).map((item) => item.id),
      [alpha.id],
    );
    assert.deepEqual(
      ctx.coding.listSessions('default', { q: alpha.branch }).map((item) => item.id),
      [alpha.id],
    );
    assert.deepEqual(ctx.coding.listSessions('default', { q: '缓存' }), [], '已清理会话不出现在搜索中');
    assert.deepEqual(
      ctx.coding.listSessions('default', { status: 'merged' }).map((item) => item.id),
      [beta.id],
    );
    assert.deepEqual(
      ctx.coding.listSessions('default', { status: 'active' }).map((item) => item.id),
      [alpha.id],
    );
    assert.throws(() => ctx.coding.listSessions('default', { status: 'deleted' as 'all' }), isCodingError('INVALID_SESSION_STATUS'));
  } finally {
    ctx.cleanup();
  }
});

test('worktree 外部丢失时安全清理：prune 登记、删除分支与归属数据目录；symlink/junction 仍拒绝', () => {
  const ctx = createEnv();
  try {
    const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '丢失清理' });
    editRound(ctx, session.id, '新增文件', (wt) => writeFileSync(join(wt, 'x.txt'), 'x\n', 'utf8'));
    rmSync(session.worktreePath, { recursive: true, force: true });
    assert.equal(existsSync(session.worktreePath), false);
    const cleaned = ctx.coding.cleanupSession('default', session.id, session.branch);
    assert.equal(cleaned.status, 'deleted');
    assert.equal(existsSync(join(ctx.dataDir, 'coding', session.id)), false);
    assert.notEqual(spawnSync('git', ['-C', ctx.repo, 'show-ref', '--verify', `refs/heads/${session.branch}`]).status, 0);
    const worktrees = runGit(['worktree', 'list', '--porcelain'], ctx.repo);
    assert.doesNotMatch(worktrees, new RegExp(session.id));

    const linked = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '链接拒绝' });
    const backup = `${linked.worktreePath}-backup`;
    renameSync(linked.worktreePath, backup);
    let junctionMade = false;
    try {
      symlinkSync(ctx.repo, linked.worktreePath, process.platform === 'win32' ? 'junction' : 'dir');
      junctionMade = true;
      assert.throws(() => ctx.coding.cleanupSession('default', linked.id, linked.branch), isCodingError('WORKTREE_SYMLINK_ESCAPE'));
    } finally {
      if (junctionMade) {
        try {
          rmSync(linked.worktreePath, { recursive: false, force: true });
        } catch {
          /* 清理 junction */
        }
      }
      renameSync(backup, linked.worktreePath);
    }
  } finally {
    ctx.cleanup();
  }
});

test('HTTP 路由：搜索参数校验、轮次 diff、回滚确认拒绝、轮次不存在 404', async () => {
  const ctx = createEnv();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).tenantId = req.get('x-maharness-tenant') ?? 'default';
    next();
  });
  registerCodingRoutes(app, { coding: ctx.coding, store: ctx.store } as unknown as RouteDeps);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const request = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: (await response.json()) as any };
  };
  try {
    const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: 'HTTP 测试' });
    const round = editRound(ctx, session.id, '写入 http.txt', (wt) => writeFileSync(join(wt, 'http.txt'), 'ok\n', 'utf8'));

    const search = await request(`/api/coding/sessions?q=${encodeURIComponent('HTTP')}`);
    assert.equal(search.status, 200);
    assert.deepEqual(
      search.data.sessions.map((item: { id: string }) => item.id),
      [session.id],
    );
    const badStatus = await request('/api/coding/sessions?status=deleted');
    assert.equal(badStatus.status, 400);
    assert.equal(badStatus.data.code, 'INVALID_SESSION_STATUS');

    const diff = await request(`/api/coding/sessions/${session.id}/rounds/${round.id}/diff`);
    assert.equal(diff.status, 200);
    assert.equal(diff.data.diff.files[0].path, 'http.txt');
    assert.match(diff.data.diff.text, /\+ok/);

    const noConfirm = await request(`/api/coding/sessions/${session.id}/rounds/${round.id}/rollback`, 'POST', {});
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.data.code, 'CONFIRM_REQUIRED');
    const rolled = await request(`/api/coding/sessions/${session.id}/rounds/${round.id}/rollback`, 'POST', { confirm: true });
    assert.equal(rolled.status, 200);
    assert.equal(rolled.data.round.status, 'rolled_back');
    assert.deepEqual(rolled.data.rolledBack, [round.id]);

    const missing = await request(`/api/coding/sessions/${session.id}/rounds/cr_missing/diff`);
    assert.equal(missing.status, 404);
    assert.equal(missing.data.code, 'CODING_ROUND_NOT_FOUND');

    const conflictSession = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '冲突路由' });
    editRound(ctx, conflictSession.id, '写入 shared.txt', (wt) => writeFileSync(join(wt, 'shared.txt'), 'session\n', 'utf8'));
    writeFileSync(join(ctx.repo, 'shared.txt'), 'main\n', 'utf8');
    runGit(['add', '-A'], ctx.repo);
    runGit(['commit', '-m', 'main conflict edit'], ctx.repo);
    const conflict = await request(`/api/coding/sessions/${conflictSession.id}/actions/merge`, 'POST', {});
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.code, 'MERGE_CONFLICT');
    assert.deepEqual(conflict.data.details.conflicts, ['shared.txt']);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.cleanup();
  }
});
