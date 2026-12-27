/** Wave 5.3 后端：分支谱系/版本切换、含图 ZIP 归档、冲突人工解决（主工作区零污染）、批量管理与 PR 状态同步。 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Express } from 'express';
import { EventBus } from '../../kernel/bus';
import { createSecretBox } from '../../kernel/secret-box';
import { CardsService } from '../cards/cards-service';
import { CodingService } from '../coding/coding-service';
import { fetchPullRequestStatus } from '../coding/pr-status';
import { crc32 } from '../session-archive';
import { Store } from '../db';
import { registerCodingOpsRoutes } from '../routes/coding-ops';
import { registerSessionBranchRoutes } from '../routes/session-branch';
import type { RouteDeps } from '../routes/shared';

type Handler = (req: unknown, res: unknown) => unknown;

function makeInvoker(register: (app: Express, deps: RouteDeps) => void, deps: Record<string, unknown>) {
  const handlers = new Map<string, Handler>();
  const app = {
    get: (path: string, h: Handler) => void handlers.set(`GET ${path}`, h),
    post: (path: string, h: Handler) => void handlers.set(`POST ${path}`, h),
  } as unknown as Express;
  register(app, deps as unknown as RouteDeps);
  return async (key: string, req: Record<string, unknown>) => {
    const h = handlers.get(key);
    assert.ok(h, `路由未注册: ${key}`);
    const state: { status: number; body?: unknown; headers: Record<string, string>; sent?: unknown; type?: string } = {
      status: 200,
      headers: {},
    };
    const res = {
      status(c: number) {
        state.status = c;
        return res;
      },
      json(b: unknown) {
        state.body = b;
        return res;
      },
      setHeader(k: string, v: string) {
        state.headers[k.toLowerCase()] = v;
        return res;
      },
      type(v: string) {
        state.type = v;
        return res;
      },
      send(v: unknown) {
        state.sent = v;
        return res;
      },
    };
    await h({ params: {}, query: {}, body: {}, headers: {}, ...req }, res);
    return state;
  };
}

function runGit(args: string[], cwd: string): string {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@local',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@local',
  };
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

test('谱系存储、fork 锚点与 lineage API 返回谱系树和同位消息版本组，并隔离租户', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-w53-lineage-'));
  const store = new Store(join(root, 'agent.db'));
  try {
    const s0 = store.createSession('m', 'p');
    store.addMessage({ sessionId: s0.id, role: 'user', content: '第一问' });
    store.addMessage({ sessionId: s0.id, role: 'assistant', content: '第一答' });
    const u2 = store.addMessage({ sessionId: s0.id, role: 'user', content: '原始第二问' });
    store.addMessage({ sessionId: s0.id, role: 'assistant', content: '第二答' });
    const call = makeInvoker(registerSessionBranchRoutes, { store });
    const fork1 = await call('POST /api/sessions/:id/fork', {
      params: { id: s0.id },
      body: { boundary: 'before', messageId: u2.id, title: '分支 A' },
    });
    assert.equal(fork1.status, 200);
    const s1 = (fork1.body as { session: { id: string; parentSessionId?: string; branchRootId?: string; forkIndex?: number } }).session;
    assert.equal(s1.parentSessionId, s0.id);
    assert.equal(s1.branchRootId, s0.id);
    assert.equal(s1.forkIndex, 2);
    assert.ok(store.getSession(s1.id)!.branchRootId === s0.id);
    store.addMessage({ sessionId: s1.id, role: 'user', content: '修改后的第二问' });
    store.addMessage({ sessionId: s1.id, role: 'assistant', content: '分支答复' });
    const forkB = await call('POST /api/sessions/:id/fork', { params: { id: s1.id }, body: { title: '分支 B' } });
    assert.equal(forkB.status, 200);
    const s2 = (forkB.body as { session: { id: string } }).session;
    const lin1 = await call('GET /api/sessions/:id/lineage', { params: { id: s1.id } });
    const body = lin1.body as {
      rootId: string;
      tree: { id: string; children: Array<{ id: string; children: Array<{ id: string }> }> };
      versions: Array<{ userIndex: number; options: Array<{ sessionId: string; isCurrent: boolean }> }>;
    };
    assert.equal(body.rootId, s0.id);
    assert.equal(body.tree.id, s0.id);
    assert.equal(body.tree.children[0].id, s1.id);
    assert.equal(body.tree.children[0].children[0].id, s2.id);
    const vGroup = body.versions.find((g) => g.userIndex === 1);
    assert.ok(vGroup, 'userIndex=1 应存在版本组');
    assert.deepEqual(vGroup.options.map((o) => o.sessionId).sort(), [s0.id, s1.id].sort());
    assert.equal(vGroup.options.find((o) => o.isCurrent)!.sessionId, s1.id);
    // 租户隔离
    const foreign = await call('GET /api/sessions/:id/lineage', { params: { id: s0.id }, tenantId: 'other-tenant' });
    assert.equal(foreign.status, 404);
    // ZIP 含图导出
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const b64 = `data:image/png;base64,${pngBytes.toString('base64')}`;
    store.addMessage({ sessionId: s0.id, role: 'user', content: '看图', images: [b64, 'https://example.com/a.png'] });
    const zipRes = await call('GET /api/sessions/:id/export', { params: { id: s0.id }, query: { format: 'zip' } });
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.type, 'application/zip');
    assert.match(zipRes.headers['content-disposition'], /\.zip"$/);
    const zipBuf = zipRes.sent as Buffer;
    const entries = readStoreZip(zipBuf);
    assert.ok(entries.has('session.md'));
    assert.ok(entries.has('session.json'));
    const md = entries.get('session.md')!.toString('utf8');
    assert.ok(md.includes('![图片](images/image-001.png)'));
    assert.ok(!md.includes(pngBytes.toString('base64')));
    assert.deepEqual(entries.get('images/image-001.png'), pngBytes);
    // CRC32 自检（标准向量）
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

function readStoreZip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let pos = 0;
  while (pos < buf.length && buf.readUInt32LE(pos) === 0x04034b50) {
    const crc = buf.readUInt32LE(pos + 14);
    const size = buf.readUInt32LE(pos + 18);
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const name = buf.subarray(pos + 30, pos + 30 + nameLen).toString('utf8');
    const data = buf.subarray(pos + 30 + nameLen + extraLen, pos + 30 + nameLen + extraLen + size);
    assert.equal(crc32(data), crc, `ZIP 条目 ${name} CRC 不匹配`);
    out.set(name, Buffer.from(data));
    pos += 30 + nameLen + extraLen + size;
  }
  return out;
}

function createCodingEnv(fetchImpl?: typeof fetch) {
  const root = mkdtempSync(join(tmpdir(), 'mh-w53-coding-'));
  const dataDir = join(root, 'data');
  const repo = join(root, 'repo');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(repo, { recursive: true });
  runGit(['init', '-b', 'main'], repo);
  writeFileSync(join(repo, 'conflict.txt'), 'base\n', 'utf8');
  writeFileSync(join(repo, 'keep.txt'), 'keep\n', 'utf8');
  runGit(['add', '-A'], repo);
  runGit(['commit', '-m', 'init'], repo);
  runGit(['remote', 'add', 'origin', 'https://github.com/acme/demo.git'], repo);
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
    config: { get: <T>(_k: string, f?: T): T => f as T },
    plugins: { resolveService: () => undefined, capabilities: () => [] },
  };
  const cards = new CardsService(kernel as never, store);
  const coding = new CodingService(kernel as never, store, cards, fetchImpl ? { fetchImpl } : {});
  const call = makeInvoker(registerCodingOpsRoutes, { store, coding, cards, kernel, fetchImpl });
  const cleanup = () => {
    cards.dispose();
    store.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { root, repo, store, workspace, cards, coding, call, cleanup };
}

function makeDivergedSession(ctx: ReturnType<typeof createCodingEnv>, branchValue: string, mainValue: string, suffix: string) {
  const session = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: `冲突-${suffix}`, baseBranch: 'main' });
  const round = ctx.coding.startRound('default', session.id, { objective: `edit conflict ${suffix}` });
  writeFileSync(join(session.worktreePath, 'conflict.txt'), `${branchValue}\n`, 'utf8');
  ctx.coding.finishRound('default', session.id, round.id);
  writeFileSync(join(ctx.repo, 'conflict.txt'), `${mainValue}\n`, 'utf8');
  runGit(['add', 'conflict.txt'], ctx.repo);
  runGit(['commit', '-m', `main change ${suffix}`], ctx.repo);
  return ctx.coding.getSession('default', session.id);
}

test('冲突人工解决：在会话 worktree 内合并、主工作区零污染、拒绝路径穿越与残留标记，解决后合并审批预检通过', async () => {
  const ctx = createCodingEnv();
  try {
    const session = makeDivergedSession(ctx, 'from-branch', 'from-main', '1');
    const mainHeadBefore = runGit(['rev-parse', 'HEAD'], ctx.repo);
    const start = await ctx.call('POST /api/coding/sessions/:id/conflicts/start', {
      params: { id: session.id },
      body: { baseBranch: 'main' },
    });
    assert.equal(start.status, 200);
    const sBody = start.body as {
      merging: boolean;
      conflicts: Array<{ path: string; segments?: Array<{ type: string; ours?: string; theirs?: string }> }>;
    };
    assert.equal(sBody.merging, true);
    assert.equal(sBody.conflicts.length, 1);
    assert.equal(sBody.conflicts[0].path, 'conflict.txt');
    const conflictSeg = sBody.conflicts[0].segments!.find((s) => s.type === 'conflict')!;
    assert.match(conflictSeg.ours!, /from-branch/);
    assert.match(conflictSeg.theirs!, /from-main/);
    // 主工作区零污染
    assert.equal(runGit(['rev-parse', 'HEAD'], ctx.repo), mainHeadBefore);
    assert.equal(runGit(['status', '--porcelain'], ctx.repo), '');

    // 非法路径与残留标记拒绝
    const badPath = await ctx.call('POST /api/coding/sessions/:id/conflicts/resolve', {
      params: { id: session.id },
      body: { resolutions: [{ path: '../escape.txt', content: 'x' }] },
    });
    assert.equal(badPath.status, 400);
    const badMarker = await ctx.call('POST /api/coding/sessions/:id/conflicts/resolve', {
      params: { id: session.id },
      body: { resolutions: [{ path: 'conflict.txt', content: '<<<<<<< HEAD\nx\n' }] },
    });
    assert.equal(badMarker.status, 400);
    assert.equal((badMarker.body as { code: string }).code, 'CONFLICT_MARKER_LEFT');

    // blockChoices 选择 theirs（main 的值）
    const resolved = await ctx.call('POST /api/coding/sessions/:id/conflicts/resolve', {
      params: { id: session.id },
      body: { resolutions: [{ path: 'conflict.txt', blockChoices: ['theirs'] }] },
    });
    assert.equal(resolved.status, 200);
    assert.equal((resolved.body as { finished: boolean }).finished, true);
    assert.equal(readFileSync(join(session.worktreePath, 'conflict.txt'), 'utf8').trim(), 'from-main');
    assert.equal(runGit(['status', '--porcelain'], session.worktreePath), '');
    const parents = runGit(['rev-list', '--parents', '-n', '1', 'HEAD'], session.worktreePath).split(/\s+/);
    assert.equal(parents.length, 3, '应生成带双亲的 merge commit');

    // 冲突解决后 merge 审批预检不再抛 MERGE_CONFLICT，能生成审批卡
    const mergeReq = ctx.coding.requestAction('default', session.id, 'merge', { baseBranch: 'main' });
    assert.ok(mergeReq.cardId);

    // 第二个会话测 abort 恢复现场
    const s2 = makeDivergedSession(ctx, 'b2', 'm2', '2');
    await ctx.call('POST /api/coding/sessions/:id/conflicts/start', { params: { id: s2.id }, body: { baseBranch: 'main' } });
    const aborted = await ctx.call('POST /api/coding/sessions/:id/conflicts/abort', { params: { id: s2.id } });
    assert.equal(aborted.status, 200);
    assert.equal(runGit(['status', '--porcelain'], s2.worktreePath), '');
  } finally {
    ctx.cleanup();
  }
});

test('批量合并审批/批量清理隔离部分失败、复述确认与 readonly 403', async () => {
  const ctx = createCodingEnv();
  try {
    const mkClean = (label: string) => {
      const s = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: label, baseBranch: 'main' });
      const r = ctx.coding.startRound('default', s.id, { objective: `clean ${label}` });
      writeFileSync(join(s.worktreePath, `${label}.txt`), `${label}\n`, 'utf8');
      ctx.coding.finishRound('default', s.id, r.id);
      return ctx.coding.getSession('default', s.id);
    };
    const s1 = mkClean('clean-a');
    const s2 = mkClean('clean-b');
    const dirty = ctx.coding.startSession('default', { workspaceId: ctx.workspace.id, title: '脏会话', baseBranch: 'main' });
    writeFileSync(join(dirty.worktreePath, 'uncommitted.txt'), 'dirty', 'utf8');
    const batchMerge = await ctx.call('POST /api/coding/sessions/batch', {
      body: { action: 'merge', ids: [s1.id, s2.id, dirty.id, dirty.id] },
    });
    assert.equal(batchMerge.status, 200);
    const mb = batchMerge.body as { succeeded: number; failed: number; results: Array<{ ok: boolean; cardId?: string }> };
    assert.equal(mb.succeeded, 2);
    assert.equal(mb.failed, 1);
    assert.ok(mb.results.filter((r) => r.ok).every((r) => Boolean(r.cardId)));

    const noConfirm = await ctx.call('POST /api/coding/sessions/batch', {
      body: { action: 'cleanup', ids: [s1.id] },
    });
    assert.equal((noConfirm.body as { failed: number }).failed, 1);
    const withConfirm = await ctx.call('POST /api/coding/sessions/batch', {
      body: { action: 'cleanup', ids: [s1.id], confirmBranches: [s1.branch] },
    });
    assert.equal((withConfirm.body as { succeeded: number }).succeeded, 1);
    assert.equal(ctx.coding.getSession('default', s1.id).status, 'deleted');

    const readonlyRes = await ctx.call('POST /api/coding/sessions/batch', {
      body: { action: 'cleanup', ids: [s2.id], confirmBranches: [s2.branch] },
      apiRole: 'readonly',
    });
    assert.equal(readonlyRes.status, 403);
  } finally {
    ctx.cleanup();
  }
});

test('PR 状态同步：mock fetch 解析 open/mergeable/merged 详情、URL 编码与 token 缺失错误', async () => {
  let listUrl = '';
  let authHeader = '';
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const h = (init?.headers ?? {}) as Record<string, string>;
    authHeader = h.Authorization;
    if (u.includes('?')) {
      listUrl = u;
      return new Response(
        JSON.stringify([
          {
            number: 8,
            state: 'closed',
            title: 'old',
            html_url: 'https://github.com/acme/demo/pull/8',
            head: { sha: 'old' },
            base: { ref: 'main' },
          },
          {
            number: 9,
            state: 'open',
            title: 'new',
            html_url: 'https://github.com/acme/demo/pull/9',
            head: { sha: 'abc' },
            base: { ref: 'main' },
            draft: false,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        number: 9,
        state: 'open',
        title: 'new PR',
        html_url: 'https://github.com/acme/demo/pull/9',
        merged: false,
        mergeable: true,
        mergeable_state: 'clean',
        head: { sha: 'abc' },
        base: { ref: 'main' },
        draft: false,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const result = await fetchPullRequestStatus(fakeFetch, {
    remoteUrl: 'git@github.com:acme/demo.git',
    token: 'tok-secret',
    head: 'feat/x',
    base: 'main',
  });
  assert.equal(result.found, true);
  assert.equal(result.number, 9);
  assert.equal(result.mergeableState, 'clean');
  assert.match(decodeURIComponent(listUrl), /head=acme:feat\/x/);
  assert.equal(authHeader, 'Bearer tok-secret');
  assert.ok(!JSON.stringify(result).includes('tok-secret'));

  // 无 token 时路由返回 400 GIT_TOKEN_MISSING
  const ctx = createCodingEnv();
  try {
    const s = makeDivergedSession(ctx, 'b', 'm', 'pr');
    const call = makeInvoker(registerCodingOpsRoutes, { store: ctx.store, coding: ctx.coding, cards: ctx.cards, kernel: {} });
    const noToken = await call('POST /api/coding/sessions/:id/pr-status', { params: { id: s.id } });
    assert.equal(noToken.status, 400);
    assert.equal((noToken.body as { code: string }).code, 'GIT_TOKEN_MISSING');
    assert.ok(existsSync(s.worktreePath));
  } finally {
    ctx.cleanup();
  }
});
