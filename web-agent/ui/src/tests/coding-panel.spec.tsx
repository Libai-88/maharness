import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CodingSessionsPanel from '../components/CodingSessionsPanel';
import { cardsApi, type CardViewWire } from '../cards-api';
import { codingApi } from '../coding-api';
import { localEnginesApi } from '../local-engines-api';
import { workspacesApi } from '../workspace-api';
import type { CodingDiffWire, CodingRoundWire, CodingSessionWire, LocalEngineWire } from '../generated/contracts';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, subscribeEvents: vi.fn(() => vi.fn()) };
});

const now = Date.now();
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);

const session: CodingSessionWire = {
  id: 'cs_1',
  tenantId: 'default',
  workspaceId: 'ws1',
  workspacePath: 'D:/repo',
  title: '修复登录',
  branch: 'maharness/coding-cs_1',
  worktreePath: 'D:/data/coding/cs_1/worktree',
  baseBranch: 'main',
  baseSha,
  headSha,
  status: 'active',
  chatSessionId: 'chat-1',
  createdAt: now,
  updatedAt: now,
};

const round: CodingRoundWire = {
  id: 'rd_1',
  codingSessionId: 'cs_1',
  tenantId: 'default',
  agent: 'host',
  objective: '实现登录重定向',
  status: 'running',
  baseSha,
  headSha: baseSha,
  filesChanged: 0,
  createdAt: now,
};

const diff: CodingDiffWire = {
  baseSha,
  headSha,
  branch: session.branch,
  digest: 'd'.repeat(64),
  changeId: 'chg_1234567890abcdef',
  text: 'diff --git a/src/login.ts b/src/login.ts\n+redirect',
  files: [{ path: 'src/login.ts', additions: 3, deletions: 1, binary: false }],
  filesChanged: 1,
  dirtyFiles: 0,
  truncated: false,
};

const approvalCard: CardViewWire = {
  id: 'card_a1',
  kind: 'approval',
  status: 'pending',
  title: `推送分支：${session.branch}`,
  body: '批准后将把当前提交推送到 origin。',
  payload: { action: 'push', headSha, digest: diff.digest, branch: session.branch },
  codingSessionId: 'cs_1',
  createdAt: now,
  expiresAt: now + 60_000,
  cardToken: 'tok_a1',
};

const engine: LocalEngineWire = {
  id: 'claude-code',
  displayName: 'Claude Code',
  enabled: true,
  allowWrite: true,
  command: 'claude',
  args: ['--json'],
  timeoutMs: 120000,
  maxConcurrency: 2,
  minIntervalMs: 500,
  rateLimitCooldownMs: 60000,
  maxQueue: 8,
  sessionResume: false,
};

function setupMocks(cards: CardViewWire[] = [approvalCard]) {
  vi.spyOn(workspacesApi, 'list').mockResolvedValue([{ id: 'ws1', path: 'D:/repo', name: '示例仓库', current: true }]);
  vi.spyOn(localEnginesApi, 'get').mockResolvedValue({ revision: 'e1', engines: [engine], errors: [], enabled: 1, writable: 1 });
  vi.spyOn(codingApi, 'listSessions').mockResolvedValue({ sessions: [session] });
  vi.spyOn(codingApi, 'createSession').mockResolvedValue({ session: { ...session, id: 'cs_2', title: '新任务' } });
  vi.spyOn(codingApi, 'getSession').mockResolvedValue({ session, rounds: [] });
  vi.spyOn(codingApi, 'getDiff').mockResolvedValue({ session, diff });
  vi.spyOn(codingApi, 'startRound').mockResolvedValue({ round });
  vi.spyOn(codingApi, 'finishRound').mockResolvedValue({ round: { ...round, status: 'completed', commitSha: headSha } });
  vi.spyOn(codingApi, 'cancelRound').mockResolvedValue({ round: { ...round, status: 'failed' } });
  vi.spyOn(codingApi, 'requestAction').mockResolvedValue({ cardId: approvalCard.id, card: approvalCard });
  vi.spyOn(codingApi, 'cleanupSession').mockResolvedValue({ ok: true, session: { ...session, status: 'deleted' } });
  vi.spyOn(cardsApi, 'list').mockResolvedValue({ cards });
  vi.spyOn(cardsApi, 'respond').mockResolvedValue({ ok: true });
  vi.spyOn(cardsApi, 'requestSecret').mockResolvedValue({ ok: true, card: { ...approvalCard, id: 'card_s1', kind: 'secret' } });
}

async function renderPanel() {
  render(<CodingSessionsPanel currentChatSessionId="chat-1" onOpenSession={vi.fn()} />);
  expect(await screen.findByText('修复登录')).toBeTruthy();
  expect(await screen.findByTestId('coding-session-summary')).toBeTruthy();
}

beforeEach(() => {
  vi.restoreAllMocks();
  setupMocks();
});

describe('CodingSessionsPanel 编码会话管理', () => {
  it('展示会话摘要、轮次与 diff，并可通过审批卡批准推送', async () => {
    await renderPanel();
    expect(screen.getByText('D:/data/coding/cs_1/worktree')).toBeTruthy();
    expect(screen.getByText('src/login.ts')).toBeTruthy();
    expect(screen.getByText(/diff --git a\/src\/login.ts/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '批准执行' }));
    await waitFor(() => expect(cardsApi.respond).toHaveBeenCalledWith(approvalCard.id, { approved: true }, 'tok_a1'));
  });

  it('手动轮次：开始本轮后可提交本轮', async () => {
    let rounds: CodingRoundWire[] = [];
    vi.mocked(codingApi.getSession).mockImplementation(async () => ({ session, rounds }));
    vi.mocked(codingApi.startRound).mockImplementation(async () => {
      rounds = [round];
      return { round };
    });
    await renderPanel();
    fireEvent.change(screen.getByLabelText('本轮目标'), { target: { value: '补充登录重定向测试' } });
    fireEvent.click(screen.getByRole('button', { name: '开始本轮' }));
    await waitFor(() => expect(codingApi.startRound).toHaveBeenCalledWith('cs_1', { objective: '补充登录重定向测试' }));
    fireEvent.click(await screen.findByRole('button', { name: '提交本轮' }));
    await waitFor(() => expect(codingApi.finishRound).toHaveBeenCalledWith('cs_1', 'rd_1'));
  });

  it('选择本地引擎时把 engineId 传给后端', async () => {
    await renderPanel();
    fireEvent.change(screen.getByLabelText('本轮目标'), { target: { value: '让本地引擎自动修复' } });
    fireEvent.change(screen.getByLabelText('执行引擎'), { target: { value: 'claude-code' } });
    fireEvent.click(screen.getByRole('button', { name: '开始本轮' }));
    await waitFor(() =>
      expect(codingApi.startRound).toHaveBeenCalledWith('cs_1', { objective: '让本地引擎自动修复', engineId: 'claude-code' }),
    );
  });

  it('创建 PR 先生成审批卡，登记 GitHub Token 生成密钥卡', async () => {
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: '创建 PR' }));
    fireEvent.click(screen.getByRole('button', { name: '生成审批卡' }));
    await waitFor(() =>
      expect(codingApi.requestAction).toHaveBeenCalledWith(
        'cs_1',
        'pr',
        expect.objectContaining({ baseBranch: 'main', title: 'maharness: 修复登录' }),
      ),
    );
    expect(await screen.findByText('已生成审批卡，请在下方审批。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /登记 GitHub Token/ }));
    await waitFor(() =>
      expect(cardsApi.requestSecret).toHaveBeenCalledWith(expect.objectContaining({ secretRef: 'github.token', codingSessionId: 'cs_1' })),
    );
  });

  it('选择工作区新建编码会话并关联当前聊天', async () => {
    await renderPanel();
    fireEvent.change(screen.getByLabelText('会话标题'), { target: { value: '新任务' } });
    fireEvent.click(screen.getByRole('button', { name: '新建编码会话' }));
    await waitFor(() =>
      expect(codingApi.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: 'ws1', title: '新任务', sessionId: 'chat-1' }),
      ),
    );
    expect(await screen.findByText('新任务')).toBeTruthy();
  });

  it('合并回基准分支只提交 baseBranch 并生成审批卡；清理需复述分支名', async () => {
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: '合并回基准分支' }));
    expect(await screen.findByTestId('coding-action-form-merge')).toBeTruthy();
    expect(screen.queryByLabelText('远端名')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '生成审批卡' }));
    await waitFor(() => expect(codingApi.requestAction).toHaveBeenCalledWith('cs_1', 'merge', { baseBranch: 'main' }));

    fireEvent.click(screen.getByRole('button', { name: '清理 worktree 与分支' }));
    const confirmButton = screen.getByRole('button', { name: '确认清理' }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('输入分支名确认清理'), { target: { value: session.branch } });
    await waitFor(() => expect(confirmButton.disabled).toBe(false));
    fireEvent.click(confirmButton);
    await waitFor(() => expect(codingApi.cleanupSession).toHaveBeenCalledWith('cs_1', session.branch));
  });
});
