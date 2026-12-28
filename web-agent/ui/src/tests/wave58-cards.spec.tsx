import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PendingInferenceCard from '../components/chat/PendingInferenceCard';
import CodingApprovalCards from '../components/coding/CodingApprovalCards';
import type { CardViewWire } from '../cards-api';
import type { ChatComposerController } from '../hooks/useChatComposer';

afterEach(() => {
  vi.restoreAllMocks();
});

function PendingHarness({ onConfirm }: { onConfirm: (objective: string, acceptance: string) => void }) {
  const [acceptance, setAcceptance] = useState('');
  const composer = { inferenceAcceptance: acceptance, setInferenceAcceptance: setAcceptance } as unknown as ChatComposerController;
  return (
    <PendingInferenceCard
      pendingInference={{ objective: '整理季度复盘报告', rationale: '缺少产物与检查标准', confidence: 0.72 }}
      composer={composer}
      streaming={false}
      onConfirmInference={onConfirm}
    />
  );
}

describe('PendingInferenceCard 键盘与焦点全链路', () => {
  it('打开后自动聚焦验收输入，Ctrl+Enter 确认，Esc 关闭并把焦点还给触发按钮', async () => {
    const onConfirm = vi.fn();
    render(<PendingHarness onConfirm={onConfirm} />);
    const trigger = screen.getByRole('button', { name: '补充验收条件' });
    trigger.focus();
    fireEvent.click(trigger);
    const sheet = await screen.findByTestId('task-confirm-sheet');
    const input = screen.getByLabelText('验收条件') as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.getAttribute('aria-keyshortcuts')).toBe('Control+Enter Meta+Enter');
    expect(sheet.textContent).toContain('Ctrl/⌘ + Enter');
    fireEvent.change(input, { target: { value: '输出 report.md 并包含结论' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onConfirm).toHaveBeenCalledWith('整理季度复盘报告', '输出 report.md 并包含结论');
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('task-confirm-sheet')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

function approvalCard(action: string): CardViewWire {
  return {
    id: `card_${action}`,
    kind: 'approval',
    status: 'pending',
    title: `${action} 操作审批`,
    body: '批准后将改动仓库状态。',
    payload: { action, branch: 'maharness/coding-cs_1', baseBranch: 'main' },
    codingSessionId: 'cs_1',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    cardToken: 'tok_a',
  };
}

describe('CodingApprovalCards 危险操作二次确认', () => {
  it('merge 需要二次确认，Enter 确认后才提交审批', async () => {
    const card = approvalCard('merge');
    const onRespond = vi.fn().mockResolvedValue(undefined);
    render(<CodingApprovalCards cards={[card]} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole('button', { name: /批准执行/ }));
    expect(onRespond).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    expect(document.activeElement).toBe(dialog);
    expect(dialog.textContent).toContain('Enter 确认 · Esc 取消');
    expect(screen.getByRole('button', { name: '确认执行' }).getAttribute('aria-keyshortcuts')).toBe('Enter');
    fireEvent.keyDown(dialog, { key: 'Enter' });
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(card, { approved: true }));
  });

  it('delete_branch 二次确认按 Esc 取消并把焦点还给批准按钮', async () => {
    const card = approvalCard('delete_branch');
    const onRespond = vi.fn();
    render(<CodingApprovalCards cards={[card]} onRespond={onRespond} />);
    const approve = screen.getByRole('button', { name: /批准执行/ });
    fireEvent.click(approve);
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onRespond).not.toHaveBeenCalled();
    const refreshedApprove = screen.getByRole('button', { name: /批准执行/ });
    await waitFor(() => expect(document.activeElement).toBe(refreshedApprove));
  });

  it('push 审批保持单击直接提交，不额外阻断既有流程', async () => {
    const card = approvalCard('push');
    const onRespond = vi.fn().mockResolvedValue(undefined);
    render(<CodingApprovalCards cards={[card]} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole('button', { name: /批准执行/ }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(card, { approved: true }));
  });
});
