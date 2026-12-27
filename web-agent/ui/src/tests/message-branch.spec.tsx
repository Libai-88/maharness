import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MessageEditDialog from '../components/chat/MessageEditDialog';
import { MessageMenu } from '../components/chat/message-menu';
import { MessageActionsContext } from '../components/chat/message-actions';
import {
  clearPendingBranchDrafts,
  requestSessionBranch,
  SESSION_BRANCH_REQUEST_EVENT,
  setPendingBranchDraft,
  takePendingBranchDraft,
} from '../session-branch-events';
import type { ChatMessage } from '../types';

function userMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return { id: 'm-u1', role: 'user', content: '原始问题', ts: 1, ...overrides };
}

afterEach(() => {
  clearPendingBranchDrafts();
  vi.restoreAllMocks();
});

describe('消息级分支事件与编辑草稿', () => {
  it('requestSessionBranch 把请求交给监听器并回传成功结果', async () => {
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent<{ messageId: string; boundary: string; resolve: (value: unknown) => void }>).detail;
      expect(detail).toMatchObject({ sessionId: 's1', messageId: 'm-u2', boundary: 'before' });
      detail.resolve({ session: { id: 's2' }, messageCount: 3 });
    });
    window.addEventListener(SESSION_BRANCH_REQUEST_EVENT, listener);
    const result = await requestSessionBranch({ sessionId: 's1', messageId: 'm-u2', boundary: 'before' });
    expect(result).toEqual({ session: { id: 's2' }, messageCount: 3 });
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener(SESSION_BRANCH_REQUEST_EVENT, listener);
  });

  it('requestSessionBranch 透传后端/网络错误', async () => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ reject: (error: Error) => void }>).detail;
      detail.reject(new Error('分叉失败'));
    };
    window.addEventListener(SESSION_BRANCH_REQUEST_EVENT, listener);
    await expect(requestSessionBranch({ sessionId: 's1', messageId: 'm-u1', boundary: 'through' })).rejects.toThrow('分叉失败');
    window.removeEventListener(SESSION_BRANCH_REQUEST_EVENT, listener);
  });

  it('分支草稿只消费一次，避免重复发送', () => {
    setPendingBranchDraft({ sessionId: 's-edit', text: '修改后的问题', images: ['img://1'] });
    expect(takePendingBranchDraft('s-edit')).toMatchObject({ sessionId: 's-edit', text: '修改后的问题', images: ['img://1'] });
    expect(takePendingBranchDraft('s-edit')).toBeNull();
  });
});

describe('MessageEditDialog 编辑并重发', () => {
  it('预填原文，提交去掉首尾空白并关闭弹窗', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onOpenChange = vi.fn();
    render(<MessageEditDialog message={userMessage()} onOpenChange={onOpenChange} onSubmit={onSubmit} />);
    const input = screen.getByTestId('message-edit-input') as HTMLTextAreaElement;
    expect(input.value).toBe('原始问题');
    fireEvent.change(input, { target: { value: '  修改后的问题  ' } });
    fireEvent.click(screen.getByTestId('message-edit-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('修改后的问题'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('空内容禁用提交；失败时显示错误且不关闭弹窗', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('会话配额已满'));
    const onOpenChange = vi.fn();
    render(<MessageEditDialog message={userMessage()} onOpenChange={onOpenChange} onSubmit={onSubmit} />);
    const input = screen.getByTestId('message-edit-input');
    fireEvent.change(input, { target: { value: '   ' } });
    expect((screen.getByTestId('message-edit-submit') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: '新的问题' } });
    fireEvent.click(screen.getByTestId('message-edit-submit'));
    expect((await screen.findByRole('alert')).textContent).toContain('会话配额已满');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('保留图片时即使清空文字仍可提交，并提示图片数量', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <MessageEditDialog message={userMessage({ content: '', images: ['a', 'b'] })} onOpenChange={() => undefined} onSubmit={onSubmit} />,
    );
    expect(screen.getByText('将保留原消息的 2 张图片。')).toBeTruthy();
    expect((screen.getByTestId('message-edit-submit') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('MessageMenu 消息级分支入口', () => {
  it('用户消息提供分支与编辑重发，助手消息只提供分支', async () => {
    const onBranchMessage = vi.fn();
    const onEditResend = vi.fn();
    const { rerender } = render(
      <MessageActionsContext.Provider value={{ onBranchMessage, onEditResend }}>
        <MessageMenu message={userMessage()} canResend onResend={vi.fn()}>
          <button type="button">气泡</button>
        </MessageMenu>
      </MessageActionsContext.Provider>,
    );
    fireEvent.contextMenu(screen.getByText('气泡'));
    fireEvent.click(await screen.findByTestId('menu-edit-resend'));
    expect(onEditResend).toHaveBeenCalledWith(expect.objectContaining({ id: 'm-u1' }));
    fireEvent.contextMenu(screen.getByText('气泡'));
    fireEvent.click(await screen.findByTestId('menu-branch'));
    expect(onBranchMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'm-u1' }));

    rerender(
      <MessageActionsContext.Provider value={{ onBranchMessage, onEditResend }}>
        <MessageMenu message={{ id: 'm-a1', role: 'assistant', content: '回答', ts: 2 }} canResend onResend={vi.fn()}>
          <button type="button">助手气泡</button>
        </MessageMenu>
      </MessageActionsContext.Provider>,
    );
    fireEvent.contextMenu(screen.getByText('助手气泡'));
    expect(await screen.findByTestId('menu-branch')).toBeTruthy();
    expect(screen.queryByTestId('menu-edit-resend')).toBeNull();
  });

  it('流式生成中不展示分支和编辑入口', async () => {
    render(
      <MessageActionsContext.Provider value={{ onBranchMessage: vi.fn(), onEditResend: vi.fn() }}>
        <MessageMenu message={userMessage()} canResend={false} onResend={vi.fn()}>
          <button type="button">流式气泡</button>
        </MessageMenu>
      </MessageActionsContext.Provider>,
    );
    fireEvent.contextMenu(screen.getByText('流式气泡'));
    await screen.findByTestId('menu-copy');
    expect(screen.queryByTestId('menu-branch')).toBeNull();
    expect(screen.queryByTestId('menu-edit-resend')).toBeNull();
  });
});
