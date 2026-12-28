import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LocalEnginesSection from '../components/settings/LocalEnginesSection';
import type { LocalEnginesResponse } from '../generated/contracts';
import { localEnginesApi } from '../local-engines-api';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const engine = {
  id: 'claude-code',
  displayName: 'Claude Code',
  enabled: true,
  allowWrite: false,
  command: 'claude',
  args: ['--json'],
  timeoutMs: 120000,
  maxConcurrency: 2,
  minIntervalMs: 500,
  rateLimitCooldownMs: 60000,
  maxQueue: 8,
  sessionResume: false,
  status: {
    engineId: 'claude-code',
    enabled: true,
    running: 1,
    queued: 0,
    maxConcurrency: 2,
    maxQueue: 8,
    minIntervalMs: 500,
    rateLimitCooldownMs: 60000,
    cooldownRemainingMs: 0,
    nextStartInMs: 0,
    lastDurationMs: 1234,
  },
} satisfies LocalEnginesResponse['engines'][number];

const emptyResponse: LocalEnginesResponse = { revision: 'r1', engines: [], errors: [], enabled: 0, writable: 0 };
const filledResponse: LocalEnginesResponse = { revision: 'r1', engines: [engine], errors: [], enabled: 1, writable: 0 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LocalEnginesSection 本地引擎设置', () => {
  it('展示引擎配置、运行状态与探测结果', async () => {
    vi.spyOn(localEnginesApi, 'get').mockResolvedValue(filledResponse);
    const probe = vi.spyOn(localEnginesApi, 'probe').mockResolvedValue({
      ok: true,
      engineId: 'claude-code',
      command: 'claude',
      resolvedPath: 'C:/bin/claude.cmd',
      durationMs: 4,
      checkedAt: 1,
    });
    render(<LocalEnginesSection />);
    expect(await screen.findByText('Claude Code')).toBeTruthy();
    expect(screen.getByText('claude --json')).toBeTruthy();
    expect(screen.getByText(/运行 1\/2/)).toBeTruthy();
    expect(screen.getByText(/最近耗时 1234ms/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '测试命令' }));
    expect(await screen.findByText(/命令可用：C:\/bin\/claude\.cmd/)).toBeTruthy();
    expect(probe).toHaveBeenCalledWith('claude-code');
  });

  it('新增引擎先校验再保存，参数按行转换且保留默认治理参数', async () => {
    const get = vi
      .spyOn(localEnginesApi, 'get')
      .mockResolvedValueOnce(emptyResponse)
      .mockResolvedValueOnce({
        ...emptyResponse,
        revision: 'r2',
        engines: [{ ...engine, id: 'helper', displayName: 'Helper', command: 'helper' }],
      });
    const save = vi.spyOn(localEnginesApi, 'save').mockResolvedValue({ ok: true, revision: 'r2' });
    render(<LocalEnginesSection />);
    expect(await screen.findByText(/还没有配置本地引擎/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '新增引擎' }));
    fireEvent.change(screen.getByLabelText('引擎标识'), { target: { value: 'helper' } });
    fireEvent.click(screen.getByRole('button', { name: '保存引擎' }));
    expect(await screen.findByText('请填写启动命令')).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'Helper' } });
    fireEvent.change(screen.getByLabelText('启动命令'), { target: { value: 'helper' } });
    fireEvent.change(screen.getByLabelText('启动参数'), { target: { value: '--json\n--fast' } });
    fireEvent.change(screen.getByLabelText('最大并发（1–8）'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: '保存引擎' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [revision, engines] = save.mock.calls[0];
    expect(revision).toBe('r1');
    expect(engines).toHaveLength(1);
    expect(engines[0]).toMatchObject({
      id: 'helper',
      displayName: 'Helper',
      command: 'helper',
      args: ['--json', '--fast'],
      enabled: true,
      allowWrite: false,
      protocol: 'jsonl',
      sessionResume: false,
      maxConcurrency: 4,
      maxQueue: 8,
      timeoutMs: 120000,
      minIntervalMs: 500,
      rateLimitCooldownMs: 60000,
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Helper')).toBeTruthy();
  });

  it('新增引擎可选择 ACP v1 协议保存并展示协议徽标', async () => {
    const get = vi
      .spyOn(localEnginesApi, 'get')
      .mockResolvedValueOnce(emptyResponse)
      .mockResolvedValueOnce({
        ...emptyResponse,
        revision: 'r2',
        engines: [{ ...engine, id: 'acp-agent', displayName: 'ACP Agent', protocol: 'acp', command: 'acp-cli' }],
      });
    const save = vi.spyOn(localEnginesApi, 'save').mockResolvedValue({ ok: true, revision: 'r2' });
    render(<LocalEnginesSection />);
    expect(await screen.findByText(/还没有配置本地引擎/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '新增引擎' }));
    expect((screen.getByLabelText('通信协议') as HTMLSelectElement).value).toBe('jsonl');
    fireEvent.change(screen.getByLabelText('引擎标识'), { target: { value: 'acp-agent' } });
    fireEvent.change(screen.getByLabelText('显示名称'), { target: { value: 'ACP Agent' } });
    fireEvent.change(screen.getByLabelText('通信协议'), { target: { value: 'acp' } });
    expect(screen.getByText(/ACP v1 · JSON-RPC stdio/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('启动命令'), { target: { value: 'acp-cli' } });
    fireEvent.click(screen.getByRole('button', { name: '保存引擎' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [, engines] = save.mock.calls[0];
    expect(engines[0]).toMatchObject({ id: 'acp-agent', protocol: 'acp', command: 'acp-cli' });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('ACP v1')).toBeTruthy();
  });

  it('删除引擎需要确认后保存剩余列表', async () => {
    vi.spyOn(localEnginesApi, 'get')
      .mockResolvedValueOnce(filledResponse)
      .mockResolvedValueOnce({ ...emptyResponse, revision: 'r2' });
    const save = vi.spyOn(localEnginesApi, 'save').mockResolvedValue({ ok: true, revision: 'r2' });
    render(<LocalEnginesSection />);
    expect(await screen.findByText('Claude Code')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    fireEvent.click(await screen.findByRole('button', { name: '删除引擎' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('r1', []));
  });
});
