import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CodingBatchBar from '../components/coding/CodingBatchBar';
import CodingConflictDialog from '../components/coding/CodingConflictDialog';
import { MessageActionsContext } from '../components/chat/message-actions';
import { UserMessageFooter } from '../components/chat/UserMessageFooter';
import SessionLineageDialog from '../components/SessionLineageDialog';
import { paginateShareBlocks, wrapText } from '../utils/session-image-export';
import type { Session, SessionLineageResponse } from '../generated/contracts';
import type { CodingSessionWire } from '../generated/contracts';
import type { ConflictDetailResponse } from '../coding-ops-api';

const lineageMock = vi.fn();
const getSessionMock = vi.fn();
vi.mock('../session-branch-api', () => ({
  sessionBranchApi: {
    lineage: (...args: unknown[]) => lineageMock(...args),
    getSession: (...args: unknown[]) => getSessionMock(...args),
  },
}));

const opsMock = {
  getConflicts: vi.fn(),
  startConflicts: vi.fn(),
  resolveConflicts: vi.fn(),
  abortConflicts: vi.fn(),
  batch: vi.fn(),
};
vi.mock('../coding-ops-api', () => ({
  codingOpsApi: {
    getConflicts: (...a: unknown[]) => opsMock.getConflicts(...a),
    startConflicts: (...a: unknown[]) => opsMock.startConflicts(...a),
    resolveConflicts: (...a: unknown[]) => opsMock.resolveConflicts(...a),
    abortConflicts: (...a: unknown[]) => opsMock.abortConflicts(...a),
    batch: (...a: unknown[]) => opsMock.batch(...a),
  },
}));

afterEach(() => {
  vi.clearAllMocks();
});

function codingSession(id: string, branch: string): CodingSessionWire {
  return { id, branch, title: id, baseBranch: 'main', status: 'active' } as unknown as CodingSessionWire;
}

describe('Wave 5.3 分享长图排版纯函数', () => {
  it('wrapText 按最大宽度折行并保留空段落，emoji 按 code point 不拆半', () => {
    const lines = wrapText('abcd\n\n🙂🙂🙂', 20, (s) => (s.codePointAt(0)! > 255 ? 14 : 6));
    expect(lines[0]).toBe('abc');
    expect(lines[1]).toBe('d');
    expect(lines[2]).toBe('');
    expect(lines.slice(3)).toEqual(['🙂', '🙂', '🙂']);
    for (const l of lines) expect(l).not.toContain('\uFFFD');
  });

  it('paginateShareBlocks 贪心分页不丢块、跳过非对话角色并保留消息首行标记', () => {
    const msgs = [
      { id: '1', role: 'user', content: 'hello world hello world' },
      { id: '2', role: 'tool', content: '内部工具输出不应进入分享图' },
      { id: '3', role: 'assistant', content: 'answer one answer two', images: ['data:image/png;base64,AAAA'] },
    ];
    const pages = paginateShareBlocks(msgs, (s) => s.length * 5, 180);
    expect(pages.length).toBeGreaterThan(1);
    const flat = pages.flat();
    expect(flat.every((b) => b.role !== ('tool' as string))).toBe(true);
    expect(flat.some((b) => b.kind === 'image' && b.src === 'data:image/png;base64,AAAA')).toBe(true);
    const firstFlags = flat.filter((b) => b.isFirstOfMessage).map((b) => b.role);
    expect(firstFlags).toEqual(['user', 'assistant']);
  });
});

describe('Wave 5.3 消息版本切换导航', () => {
  const group = {
    userIndex: 0,
    currentSessionId: 's2',
    currentMessageId: 'm2',
    options: [
      { sessionId: 's1', messageId: 'm1', title: '分支1', preview: 'v1', isCurrent: false },
      { sessionId: 's2', messageId: 'm2', title: '分支2', preview: 'v2', isCurrent: true },
      { sessionId: 's3', messageId: 'm3', title: '分支3', preview: 'v3', isCurrent: false },
    ],
  };

  it('在含多版本的分支上渲染 < 2/3 > 并切换到相邻分支', async () => {
    const switchTo = vi.fn().mockResolvedValue(undefined);
    render(
      <MessageActionsContext.Provider value={{ versionSwitch: { byMessageId: new Map([['m2', group]]), switchTo } }}>
        <UserMessageFooter message={{ id: 'm2', role: 'user', content: 'hi', ts: 1 }} canResend={false} onResend={vi.fn()} />
      </MessageActionsContext.Provider>,
    );
    expect(screen.getByTestId('branch-version-nav').textContent).toContain('2/3');
    expect((screen.getByTestId('branch-version-prev') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('branch-version-next') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('branch-version-prev'));
    await waitFor(() => expect(switchTo).toHaveBeenCalledWith('s1'));
  });

  it('无版本组时仅渲染重试，不可重发且无版本组时不渲染', () => {
    const onResend = vi.fn();
    const { rerender } = render(
      <UserMessageFooter message={{ id: 'm9', role: 'user', content: 'hi', ts: 1 }} canResend onResend={onResend} />,
    );
    expect(screen.queryByTestId('branch-version-nav')).toBeNull();
    fireEvent.click(screen.getByLabelText('重试这条消息'));
    expect(onResend).toHaveBeenCalledWith('hi', undefined, undefined);
    rerender(<UserMessageFooter message={{ id: 'm9', role: 'user', content: 'hi', ts: 1 }} canResend={false} onResend={onResend} />);
    expect(screen.queryByLabelText('重试这条消息')).toBeNull();
  });
});

describe('Wave 5.3 分支谱系弹窗', () => {
  it('渲染嵌套谱系树与版本计数，切换分支后广播事件并关闭弹窗', async () => {
    const res: SessionLineageResponse = {
      rootId: 'root',
      currentId: 'child',
      versions: [{ userIndex: 1, currentMessageId: 'm1', options: [] }] as unknown as SessionLineageResponse['versions'],
      tree: {
        id: 'root',
        title: '原始会话',
        isCurrent: false,
        messageCount: 6,
        forkIndex: 0,
        updatedAt: 1,
        archived: 0,
        children: [
          {
            id: 'child',
            title: '分支会话',
            isCurrent: true,
            messageCount: 8,
            parentSessionId: 'root',
            forkIndex: 4,
            updatedAt: 2,
            archived: 0,
            children: [],
          },
        ],
      },
    };
    lineageMock.mockResolvedValue(res);
    const fullSession = { id: 'root', title: '原始会话' } as Session;
    getSessionMock.mockResolvedValue(fullSession);
    const events: string[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent<{ session: Session }>).detail.session.id);
    window.addEventListener('maharness:session-forked', listener);
    const onOpenChange = vi.fn();
    try {
      render(<SessionLineageDialog session={{ id: 'child', title: '分支会话' } as Session} open onOpenChange={onOpenChange} />);
      await screen.findByText('原始会话');
      expect(screen.getByText('当前分支')).toBeTruthy();
      expect(screen.getByText(/1 处消息版本可切换/)).toBeTruthy();
      fireEvent.click(screen.getByTestId('lineage-switch-root'));
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      expect(events).toEqual(['root']);
    } finally {
      window.removeEventListener('maharness:session-forked', listener);
    }
  });
});

describe('Wave 5.3 CodingSession 冲突解决与批量操作', () => {
  it('冲突弹窗按块三选一后提交 blockChoices 并在完成后提示', async () => {
    const detail: ConflictDetailResponse = {
      session: codingSession('cs1', 'feat/a'),
      merging: true,
      conflicts: [
        {
          path: 'src/app.ts',
          binary: false,
          segments: [
            { type: 'text', text: 'line0\n' },
            { type: 'conflict', ours: 'ours-1', theirs: 'theirs-1' },
            { type: 'text', text: '\nline1\n' },
            { type: 'conflict', ours: 'ours-2', theirs: 'theirs-2' },
          ],
        } as unknown as ConflictDetailResponse['conflicts'][number],
      ],
    };
    opsMock.getConflicts.mockResolvedValue(detail);
    opsMock.resolveConflicts.mockResolvedValue({ finished: true, remaining: [] });
    render(<CodingConflictDialog session={codingSession('cs1', 'feat/a')} open onOpenChange={vi.fn()} onChanged={vi.fn()} />);
    await screen.findByTestId('conflict-block-0');
    fireEvent.click(screen.getByTestId('conflict-choice-src/app.ts-0-theirs'));
    fireEvent.click(screen.getByTestId('conflict-choice-src/app.ts-1-both'));
    fireEvent.click(screen.getByTestId('conflict-submit-btn'));
    await waitFor(() =>
      expect(opsMock.resolveConflicts).toHaveBeenCalledWith('cs1', [{ path: 'src/app.ts', blockChoices: ['theirs', 'both'] }]),
    );
  });

  it('批量合并直接生成审批卡；批量清理必须勾选核对确认后携带分支名提交', async () => {
    opsMock.batch.mockResolvedValue({ results: [], succeeded: 2, failed: 0 });
    const onChanged = vi.fn();
    const onCheckedChange = vi.fn();
    const sessions = [codingSession('cs1', 'b/one'), codingSession('cs2', 'b/two')];
    const { rerender } = render(
      <CodingBatchBar sessions={sessions} checkedIds={new Set()} onCheckedChange={onCheckedChange} onChanged={onChanged} />,
    );
    expect(screen.queryByTestId('coding-batch-bar')).toBeNull();

    rerender(
      <CodingBatchBar sessions={sessions} checkedIds={new Set(['cs1', 'cs2'])} onCheckedChange={onCheckedChange} onChanged={onChanged} />,
    );
    expect(screen.getByTestId('coding-batch-bar').textContent).toContain('已选 2 项');

    fireEvent.click(screen.getByTestId('batch-cleanup-btn'));
    const submit = screen.getByTestId('batch-cleanup-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('batch-cleanup-ack'));
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() =>
      expect(opsMock.batch).toHaveBeenCalledWith({ action: 'cleanup', ids: ['cs1', 'cs2'], confirmBranches: ['b/one', 'b/two'] }),
    );
    expect(onChanged).toHaveBeenCalled();

    opsMock.batch.mockClear();
    fireEvent.click(screen.getByTestId('batch-merge-btn'));
    await waitFor(() => expect(opsMock.batch).toHaveBeenCalledWith({ action: 'merge', ids: ['cs1', 'cs2'] }));
  });
});
