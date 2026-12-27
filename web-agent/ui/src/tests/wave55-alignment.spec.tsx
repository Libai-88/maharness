import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AutomationNotifyPanel from '../components/automations/AutomationNotifyPanel';
import WorkbenchDueReminders from '../components/workbench/WorkbenchDueReminders';
import WorkbenchBatchTools from '../components/workbench/WorkbenchBatchTools';

const mocks = vi.hoisted(() => ({
  channels: vi.fn(),
  saveChannel: vi.fn(),
  deleteChannel: vi.fn(),
  testChannel: vi.fn(),
  policy: vi.fn(),
  savePolicy: vi.fn(),
  silences: vi.fn(),
  addSilence: vi.fn(),
  deleteSilence: vi.fn(),
  deliveries: vi.fn(),
  retryDelivery: vi.fn(),
  reminders: vi.fn(),
  snooze: vi.fn(),
  archiveProject: vi.fn(),
  templates: vi.fn(),
}));

vi.mock('../utils/wave55-api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../utils/wave55-api')>();
  return {
    ...orig,
    notifyApi: {
      channels: mocks.channels,
      saveChannel: mocks.saveChannel,
      deleteChannel: mocks.deleteChannel,
      testChannel: mocks.testChannel,
      policy: mocks.policy,
      savePolicy: mocks.savePolicy,
      silences: mocks.silences,
      addSilence: mocks.addSilence,
      deleteSilence: mocks.deleteSilence,
      deliveries: mocks.deliveries,
      retryDelivery: mocks.retryDelivery,
    },
    workbenchGovApi: {
      reminders: mocks.reminders,
      snooze: mocks.snooze,
      archiveProject: mocks.archiveProject,
      templates: mocks.templates,
      batchItems: vi.fn(),
      createTemplateFromItems: vi.fn(),
      applyTemplate: vi.fn(),
    },
  };
});

const defaultPolicy = {
  enabled: true,
  defaultChannelIds: ['ch1'],
  inhibitCritical: true,
  sendResolved: true,
  escalateAfterMinutes: 60,
  groupIntervalMs: 0,
  maxAttempts: 3,
  retryBaseMs: 2000,
  timeoutMs: 10000,
  quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: 'Asia/Shanghai', suppressCritical: false },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.channels.mockResolvedValue({
    channels: [{ id: 'ch1', name: '飞书告警群', kind: 'im', enabled: true, url: 'https://open.feishu.cn/hook/1', hasSecret: true }],
  });
  mocks.policy.mockResolvedValue({ policy: defaultPolicy });
  mocks.silences.mockResolvedValue({ silences: [] });
  mocks.deliveries.mockResolvedValue({
    deliveries: [
      {
        id: 'd1',
        channelId: 'ch1',
        channelName: '飞书告警群',
        kind: 'im',
        title: '[严重] 失败',
        state: 'degraded',
        severity: 'critical',
        event: 'firing',
        attempts: 3,
        nextAttemptAt: 1,
        lastError: 'HTTP 500',
        updatedAt: 1,
      },
    ],
  });
  mocks.retryDelivery.mockResolvedValue({ delivery: { id: 'd1', state: 'delivered' } });
  mocks.addSilence.mockResolvedValue({ silence: { id: 's1' } });
  mocks.savePolicy.mockResolvedValue({ policy: defaultPolicy });
  mocks.snooze.mockResolvedValue({ snoozeUntil: Date.now() + 900_000 });
  mocks.reminders.mockResolvedValue({
    items: [
      {
        item: { id: 'it1', title: '提交季度总结', due: '2026-12-28', dueTime: '09:00' },
        dueAt: 1,
        overdueMinutes: 125,
        level: 'critical',
        state: 'overdue',
      },
    ],
    counts: { total: 1, overdue: 1, critical: 1, dueSoon: 0 },
  });
  mocks.archiveProject.mockResolvedValue({ archivedCount: 2 });
  mocks.templates.mockResolvedValue({ templates: [] });
});

afterEach(cleanup);

describe('Wave 5.5 自动化外部通知面板', () => {
  it('渐进披露展开加载渠道与降级投递，支持手动重发、新增静默与保存路由策略', async () => {
    const { getByTestId, queryByText, getAllByText } = render(<AutomationNotifyPanel />);
    expect(mocks.channels.mock.calls.length).toBe(0);
    fireEvent.click(getByTestId('automation-notify-toggle'));
    await waitFor(() => expect(getAllByText('飞书告警群').length).toBeGreaterThan(0));
    expect(queryByText('降级待重发')).not.toBeNull();

    fireEvent.click(getByTestId('notify-retry-d1'));
    await waitFor(() => expect(mocks.retryDelivery.mock.calls[0]?.[0]).toBe('d1'));

    fireEvent.change(getByTestId('notify-silence-comment'), { target: { value: '周末版本维护窗口' } });
    fireEvent.click(getByTestId('notify-silence-add'));
    await waitFor(() => expect(mocks.addSilence.mock.calls[0]?.[0]).toMatchObject({ comment: '周末版本维护窗口' }));

    fireEvent.click(getByTestId('notify-policy-save'));
    await waitFor(() => expect(mocks.savePolicy.mock.calls.length).toBe(1));
  });
});

describe('Wave 5.5 工作台提醒与批量治理组件', () => {
  it('到期提醒展示逾期等级，点击延后 15 分钟后请求 snooze 并刷新移除', async () => {
    const { getByTestId, getByText } = render(<WorkbenchDueReminders />);
    await waitFor(() => expect(getByText('提交季度总结')).not.toBeNull());
    expect(getByText('逾期 125 分钟')).not.toBeNull();
    fireEvent.click(getByTestId('snooze-15-it1'));
    await waitFor(() => expect(mocks.snooze.mock.calls[0]?.slice(0, 2)).toEqual(['it1', 15]));
  });

  it('批量治理折叠面板默认收起，展开后可发起项目联动归档', async () => {
    const { getByTestId } = render(
      <WorkbenchBatchTools projects={[{ id: 'p1', name: '交付项目', status: 'active', stage: '', next: '', blocker: '', updatedAt: 1 }]} />,
    );
    expect(mocks.templates.mock.calls.length).toBe(0);
    fireEvent.click(getByTestId('wb-batch-tools-toggle'));
    await waitFor(() => expect(getByTestId('wb-archive-submit')).not.toBeNull());
    fireEvent.click(getByTestId('wb-archive-submit'));
    await waitFor(() => expect(mocks.archiveProject.mock.calls[0]).toEqual(['p1', true]));
  });
});
