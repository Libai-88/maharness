import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExecutionSandboxCard from '../components/security-center/ExecutionSandboxCard';
import { sandboxApi } from '../sandbox-api';

vi.mock('../sandbox-api', () => ({
  sandboxApi: {
    status: vi.fn(),
    configure: vi.fn(),
    terminateAll: vi.fn(),
    decideEscalation: vi.fn(),
  },
}));

const baseStatus = {
  ok: true,
  settings: { defaultLevel: 'L1', envMode: 'scrub-secrets', processSandboxEnabled: true, backgroundSandboxEnabled: false },
  capabilities: { l1Available: true, l2Available: true, networkEnforcement: 'proxy-env', networkHardIsolation: false },
  activeCount: 2,
  totalRssBytes: 128 * 1024 * 1024,
  stats: { totalStarted: 10, totalDenied: 3, byKind: { path: 2, network: 1, process: 0 } },
  pendingEscalations: [
    {
      id: 'esc-1',
      sessionKey: 's1',
      deniedResource: { kind: 'path', value: 'D:\\work\\a.txt', operation: 'write' },
      status: 'pending',
      createdAt: 1,
    },
  ],
};

describe('ExecutionSandboxCard', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(sandboxApi.status).mockResolvedValue(baseStatus as never);
    vi.mocked(sandboxApi.configure).mockResolvedValue({ ok: true, settings: { defaultLevel: 'L2', envMode: 'scrub-secrets' } } as never);
    vi.mocked(sandboxApi.terminateAll).mockResolvedValue({ ok: true, terminated: 2 });
    vi.mocked(sandboxApi.decideEscalation).mockResolvedValue({ ok: true, escalation: {} as never });
  });

  it('展示默认级别、拦截统计、活跃进程与最小范围提权申请', async () => {
    render(<ExecutionSandboxCard />);
    await waitFor(() => expect(screen.getByText('D:\\work\\a.txt')).toBeTruthy());
    expect(screen.getByText(/活跃沙箱 2 个/)).toBeTruthy();
    expect(screen.getByText(/路径 2 · 网络 1/)).toBeTruthy();
    expect(screen.getByText(/回环白名单代理/)).toBeTruthy();
  });

  it('切换外部命令与后台沙箱范围开关调用 configure 接口', async () => {
    render(<ExecutionSandboxCard />);
    const procSwitch = await screen.findByRole('switch', { name: '一次性外部命令启用沙箱' });
    const bgSwitch = screen.getByRole('switch', { name: '后台运行命令启用沙箱' });
    expect(procSwitch.getAttribute('aria-checked')).toBe('true');
    expect(bgSwitch.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(procSwitch);
    await waitFor(() => expect(sandboxApi.configure).toHaveBeenCalledWith({ processSandboxEnabled: false }));
    fireEvent.click(bgSwitch);
    await waitFor(() => expect(sandboxApi.configure).toHaveBeenCalledWith({ backgroundSandboxEnabled: true }));
  });

  it('切换 L2、批准精确资源与一键终止均调用对应接口', async () => {
    render(<ExecutionSandboxCard />);
    await waitFor(() => expect(screen.getByText('批准仅此资源')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'L2' }));
    await waitFor(() => expect(sandboxApi.configure).toHaveBeenCalledWith({ defaultLevel: 'L2' }));
    fireEvent.click(screen.getByText('批准仅此资源'));
    await waitFor(() => expect(sandboxApi.decideEscalation).toHaveBeenCalledWith('esc-1', true));
    fireEvent.click(screen.getByText('一键全部终止'));
    await waitFor(() => expect(sandboxApi.terminateAll).toHaveBeenCalled());
  });

  it('接口返回空对象或非数组字段时安全兜底不崩溃', async () => {
    vi.mocked(sandboxApi.status).mockResolvedValue({} as never);
    render(<ExecutionSandboxCard />);
    await waitFor(() => expect(screen.getByTestId('execution-sandbox-card')).toBeTruthy());
    expect(screen.getByText(/活跃沙箱 0 个/)).toBeTruthy();
  });
});
