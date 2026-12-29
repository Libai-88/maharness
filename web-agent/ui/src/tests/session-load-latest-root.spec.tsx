import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionLoad } from '../hooks/use-session-load';
import { runsApi } from '../run-api';

const activeRunFixture = {
  id: 'run-active',
  sessionId: 's1',
  objective: '进行中的任务',
  providerId: 'p',
  model: 'm',
  status: 'running',
  cost: 0,
  tokensIn: 1,
  tokensOut: 2,
  createdAt: 1,
  updatedAt: 2,
};

vi.mock('../run-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../run-api')>();
  return {
    ...actual,
    runsApi: {
      ...actual.runsApi,
      list: vi.fn(async () => []),
      latestRoot: vi.fn(async () => [activeRunFixture]),
    },
    subscribeRun: vi.fn(async () => undefined),
  };
});

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, planApi: { ...actual.planApi, get: vi.fn(async () => null) } };
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('切会话最新根任务轻量查询', () => {
  it('使用 latestRoot 轻量接口而非拉 500 条全量列表，并正确装载活跃 run', async () => {
    const setCurrentRun = vi.fn();
    const { unmount } = renderHook(() =>
      useSessionLoad({
        activeId: 's1',
        focusMessageId: null,
        activeIdRef: { current: 's1' },
        abortRef: { current: null },
        handlerRef: { current: () => ({}) } as never,
        paging: {
          reset: vi.fn(),
          loadInitial: vi.fn(async () => ({ messages: [], totalCost: 0, hasMore: false })),
          apply: vi.fn(),
        } as never,
        setCurrentRun,
        setStreaming: vi.fn(),
        setPlan: vi.fn(),
        setMessages: vi.fn(),
      }),
    );
    await waitFor(() => expect(runsApi.latestRoot).toHaveBeenCalledWith('s1'));
    await waitFor(() => expect(setCurrentRun).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'run-active' })));
    expect(runsApi.list).not.toHaveBeenCalled();
    unmount();
  });
});
