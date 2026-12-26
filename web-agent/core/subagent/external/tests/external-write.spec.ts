import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearPendingChanges } from '../pending';
import { JsonlExternalAgentAdapter } from '../process-adapter';
import { externalAgentsFromConfig } from '../registry';
import { applyExternalChangesToolDef, externalAgentToolDef } from '../tool';
import type { ExternalAgentResult } from '../types';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'fake-agent.mjs');
const roots: string[] = [];

after(() => {
  clearPendingChanges();
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      /* Windows 延迟释放 */
    }
  }
});

function adapter(allowWrite: boolean) {
  return new JsonlExternalAgentAdapter({
    id: 'fake',
    enabled: true,
    allowWrite,
    command: process.execPath,
    args: [fixture],
    timeoutMs: 5000,
  });
}

function repoFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'mh-external-write-'));
  roots.push(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 'fixture@local');
  git('config', 'user.name', 'fixture');
  writeFileSync(join(root, 'a.txt'), 'hello\n');
  writeFileSync(join(root, 'old.txt'), 'old\n');
  writeFileSync(join(root, 'keep.txt'), 'keep\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return root;
}

interface HandlerResult {
  ok: boolean;
  error?: string;
  data?: ExternalAgentResult & { applied?: boolean; fileCount?: number; files?: string[] };
  evidence?: { kind: string; label: string; value: Record<string, unknown> }[];
}

function context(root: string, runId = 'run-1') {
  return { sandboxRoot: root, tenantId: 'default', runId, turn: 0 } as never;
}

describe('外部 Agent 写任务隔离与证据回流', () => {
  test('写模式默认关闭，需显式 allowWrite 且写任务走审批', () => {
    const adapters = externalAgentsFromConfig([{ id: 'a', command: 'node', enabled: true }]);
    assert.equal(adapters[0]?.allowWrite, false);
    assert.equal(adapter(true).allowWrite, true);
    const readTool = externalAgentToolDef([adapter(false)]);
    assert.equal(readTool.assessApproval?.({ mode: 'read' }, context(tmpdir())).needsApproval, false);
    assert.equal(readTool.assessApproval?.({ mode: 'write' }, context(tmpdir())).needsApproval, true);
    const applyTool = applyExternalChangesToolDef();
    assert.equal(applyTool.risk, 'high');
    assert.equal(applyTool.approval, true);
    assert.equal(applyTool.sideEffect, 'write');
  });

  test('未开启 allowWrite 或非 Git 工作区时写模式返回结构化失败', async () => {
    const root = repoFixture();
    const locked = await externalAgentToolDef([adapter(false)]).handler({ objective: 'edit', mode: 'write' }, context(root));
    assert.equal((locked as HandlerResult).ok, false);
    assert.match((locked as HandlerResult).error ?? '', /allowWrite/);
    const plainDir = mkdtempSync(join(tmpdir(), 'mh-external-plain-'));
    roots.push(plainDir);
    const noGit = await externalAgentToolDef([adapter(true)]).handler({ objective: 'edit', mode: 'write' }, context(plainDir));
    assert.equal((noGit as HandlerResult).ok, false);
    assert.match((noGit as HandlerResult).error ?? '', /Git/);
  });

  test('写模式只在隔离 worktree 改动并返回 diff/证据，确认后才应用差异', async () => {
    const root = repoFixture();
    const tool = externalAgentToolDef([adapter(true)]);
    const result = (await tool.handler({ objective: 'edit unknown-cost', mode: 'write' }, context(root))) as HandlerResult;
    assert.equal(result.ok, true);
    assert.equal(result.data?.costStatus, 'unknown');
    const change = result.data?.change;
    assert.ok(change, '应返回变更摘要');
    assert.equal(change.applyable, true);
    assert.equal(change.digest.length, 64);
    assert.deepEqual(
      change.files.map((file) => [file.path, file.status]),
      [
        ['a.txt', 'modified'],
        ['nested/new.txt', 'added'],
      ],
    );
    assert.match(change.diff, /\+world/);
    assert.match(change.diff, /\+new file/);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'hello\n');
    assert.equal(existsSync(join(root, 'nested', 'new.txt')), false);
    const worktrees = execFileSync('git', ['worktree', 'list'], { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/);
    assert.equal(worktrees.length, 1);
    assert.equal(result.evidence?.[0]?.kind, 'custom');
    assert.equal(result.evidence?.[0]?.value.source, 'external_agent');
    assert.equal(result.evidence?.[0]?.value.mode, 'write');

    const applyTool = applyExternalChangesToolDef();
    const wrongDigest = (await applyTool.handler({ changeId: change.changeId, digest: '0'.repeat(64) }, context(root))) as HandlerResult;
    assert.equal(wrongDigest.ok, false);
    assert.match(wrongDigest.error ?? '', /指纹/);

    writeFileSync(join(root, 'a.txt'), 'tampered\n');
    const stale = (await applyTool.handler({ changeId: change.changeId, digest: change.digest }, context(root))) as HandlerResult;
    assert.equal(stale.ok, false);
    assert.match(stale.error ?? '', /原工作区已变化/);
    writeFileSync(join(root, 'a.txt'), 'hello\n');

    const wrongRun = (await applyTool.handler(
      { changeId: change.changeId, digest: change.digest },
      context(root, 'run-2'),
    )) as HandlerResult;
    assert.equal(wrongRun.ok, false);
    assert.match(wrongRun.error ?? '', /当前任务/);

    const applied = (await applyTool.handler({ changeId: change.changeId, digest: change.digest }, context(root))) as HandlerResult;
    assert.equal(applied.ok, true, applied.error);
    assert.equal(applied.data?.fileCount, 2);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'hello\nworld\n');
    assert.equal(readFileSync(join(root, 'nested', 'new.txt'), 'utf8'), 'new file\n');
    assert.equal(applied.evidence?.[0]?.value.type, 'external_agent_apply');
    const again = (await applyTool.handler({ changeId: change.changeId, digest: change.digest }, context(root))) as HandlerResult;
    assert.equal(again.ok, false);
  });

  test('删除类变更可回放，无改动写任务不产生可应用变更', async () => {
    const root = repoFixture();
    const tool = externalAgentToolDef([adapter(true)]);
    const result = (await tool.handler({ objective: 'edit delete', mode: 'write' }, context(root))) as HandlerResult;
    const change = result.data?.change;
    assert.ok(change);
    const deleted = change.files.find((file) => file.path === 'old.txt');
    assert.equal(deleted?.status, 'deleted');
    assert.equal(existsSync(join(root, 'old.txt')), true);
    const applyTool = applyExternalChangesToolDef();
    const applied = (await applyTool.handler({ changeId: change.changeId, digest: change.digest }, context(root))) as HandlerResult;
    assert.equal(applied.ok, true, applied.error);
    assert.equal(existsSync(join(root, 'old.txt')), false);

    const noop = (await tool.handler({ objective: 'noop-write', mode: 'write' }, context(root))) as HandlerResult;
    assert.equal(noop.ok, true);
    const noopChange = noop.data?.change;
    assert.equal(noopChange?.applyable, false);
    assert.equal(noopChange?.files.length, 0);
    const missing = (await applyTool.handler(
      { changeId: noopChange?.changeId ?? '', digest: noopChange?.digest ?? '' },
      context(root),
    )) as HandlerResult;
    assert.equal(missing.ok, false);
  });
});
