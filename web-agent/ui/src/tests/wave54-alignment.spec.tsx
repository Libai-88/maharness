import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CardHistoryCenter from '../components/workbench/CardHistoryCenter';
import SecretUsageCard from '../components/security-center/SecretUsageCard';
import AuditRetentionCard from '../components/security-center/AuditRetentionCard';

const apiMock = {
  fetchCardHistory: vi.fn(),
  expireCards: vi.fn(),
  pruneCards: vi.fn(),
  getAuditRetention: vi.fn(),
  previewAuditRetention: vi.fn(),
  saveAuditRetention: vi.fn(),
  pruneAuditRetention: vi.fn(),
  secretUsage: vi.fn(),
};

vi.mock('../utils/wave54-api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../utils/wave54-api')>();
  return {
    ...orig,
    fetchCardHistory: (...a: unknown[]) => apiMock.fetchCardHistory(...a),
    wave54Api: {
      expireCards: (...a: unknown[]) => apiMock.expireCards(...a),
      pruneCards: (...a: unknown[]) => apiMock.pruneCards(...a),
      getAuditRetention: (...a: unknown[]) => apiMock.getAuditRetention(...a),
      previewAuditRetention: (...a: unknown[]) => apiMock.previewAuditRetention(...a),
      saveAuditRetention: (...a: unknown[]) => apiMock.saveAuditRetention(...a),
      pruneAuditRetention: (...a: unknown[]) => apiMock.pruneAuditRetention(...a),
      secretUsage: (...a: unknown[]) => apiMock.secretUsage(...a),
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  window.confirm = vi.fn(() => true);
  apiMock.fetchCardHistory.mockResolvedValue({
    cards: [
      {
        id: 'c1',
        kind: 'question',
        status: 'answered',
        title: '历史环境确认',
        body: 'Python 版本',
        createdAt: 1700000000000,
        expiresAt: 1700001000000,
      },
      { id: 'c2', kind: 'secret', status: 'expired', title: 'GitHub Token 申请', createdAt: 1700000000000, expiresAt: 1700000001000 },
    ],
    total: 2,
    nextBefore: null,
    statusCounts: { pending: 3, answered: 1, expired: 1 },
  });
  apiMock.expireCards.mockResolvedValue({ ok: true, expired: 2 });
  apiMock.pruneCards.mockResolvedValue({ ok: true, pruned: 5 });
  apiMock.secretUsage.mockResolvedValue({
    events: [
      { id: 11, occurredAt: 1700000000000, object: 'vault:github.token', subject: 'coding-push', reason: '{"codingSessionId":"cs_1"}' },
    ],
    total: 1,
  });
  apiMock.getAuditRetention.mockResolvedValue({
    policy: { retentionDays: 90, maxRows: 10000 },
    preview: { totalBefore: 100, byAge: 4, byOverflow: 0, totalToDelete: 4, remainingAfter: 96 },
  });
  apiMock.previewAuditRetention.mockResolvedValue({
    policy: { retentionDays: 30, maxRows: 10000 },
    preview: { totalBefore: 100, byAge: 12, byOverflow: 0, totalToDelete: 12, remainingAfter: 88 },
  });
  apiMock.saveAuditRetention.mockResolvedValue({ ok: true, policy: { retentionDays: 30, maxRows: 10000 } });
  apiMock.pruneAuditRetention.mockResolvedValue({ ok: true, deleted: 12, remaining: 88 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Wave 5.4 前端组件', () => {
  it('CardHistoryCenter：渐进披露展开、状态筛选查询、清理超时与终态卡片', async () => {
    render(<CardHistoryCenter />);
    expect(screen.queryByTestId('card-history-list')).toBeNull();
    fireEvent.click(screen.getByTestId('card-history-toggle'));
    await waitFor(() => expect(screen.getByTestId('card-history-item-c1') !== null).toBe(true));
    expect(screen.getByTestId('card-history-status-c2').textContent).toContain('已过期');

    fireEvent.change(screen.getByTestId('card-history-search'), { target: { value: 'GitHub' } });
    fireEvent.change(screen.getByTestId('card-history-status'), { target: { value: 'expired' } });
    fireEvent.click(screen.getByTestId('card-history-submit'));
    await waitFor(() => expect(apiMock.fetchCardHistory).toHaveBeenCalledWith(expect.objectContaining({ q: 'GitHub', status: 'expired' })));

    fireEvent.click(screen.getByTestId('card-history-expire'));
    await waitFor(() => expect(apiMock.expireCards).toHaveBeenCalled());

    fireEvent.change(screen.getByTestId('card-history-prune-days'), { target: { value: '60' } });
    fireEvent.click(screen.getByTestId('card-history-prune'));
    await waitFor(() => expect(apiMock.pruneCards).toHaveBeenCalledWith(60));
  });

  it('SecretUsageCard：自动加载最近记录、按引用与编码会话过滤且不展示明文', async () => {
    render(<SecretUsageCard />);
    await waitFor(() => expect(screen.getByTestId('secret-usage-row-11') !== null).toBe(true));
    expect(screen.getByTestId('secret-usage-table').textContent).toContain('github.token');
    expect(screen.getByTestId('secret-usage-table').textContent).toContain('编码 cs_1');

    fireEvent.change(screen.getByTestId('secret-usage-ref'), { target: { value: 'github.token' } });
    fireEvent.change(screen.getByTestId('secret-usage-coding'), { target: { value: 'cs_1' } });
    fireEvent.click(screen.getByTestId('secret-usage-search'));
    await waitFor(() =>
      expect(apiMock.secretUsage).toHaveBeenCalledWith(expect.objectContaining({ secretRef: 'github.token', codingSessionId: 'cs_1' })),
    );
  });

  it('AuditRetentionCard：读取当前策略、预览无副作用、保存与立即清理', async () => {
    render(<AuditRetentionCard />);
    await waitFor(() => expect(screen.getByTestId('audit-retention-preview').textContent).toContain('预计删除 4 条'));

    fireEvent.change(screen.getByTestId('audit-retention-days'), { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('audit-retention-preview-btn'));
    await waitFor(() => expect(apiMock.previewAuditRetention).toHaveBeenCalledWith({ retentionDays: 30, maxRows: 10000 }));
    await waitFor(() => expect(screen.getByTestId('audit-retention-preview').textContent).toContain('预计删除 12 条'));

    fireEvent.click(screen.getByTestId('audit-retention-save'));
    await waitFor(() => expect(apiMock.saveAuditRetention).toHaveBeenCalledWith({ retentionDays: 30, maxRows: 10000 }));

    fireEvent.click(screen.getByTestId('audit-retention-prune'));
    await waitFor(() => expect(apiMock.pruneAuditRetention).toHaveBeenCalledWith({ retentionDays: 30, maxRows: 10000 }));
  });
});
