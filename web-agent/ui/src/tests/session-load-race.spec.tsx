import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionLoad } from '../hooks/use-session-load';
import { runsApi } from '../run-api';
import { planApi } from '../api';

vi.mock('../run-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../run-api')>();
  return {
    ...actual,
    runsApi: { ...actual.runsApi, latestRoot: vi.fn(async () => []), list: vi.fn(async () => []) },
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

describe('useSessionLoad 清理与焦点切换边界', () => {
  it('搜索焦点变化不重载会话、不误杀后来启动的流；卸载只中止本 effect 拥有的控制器', async () => {
    const older = new AbortController();
    const newer = new AbortController();
    const abortRef = { current: older as AbortController | null };
    const setStreaming = vi.fn();
    const setCurrentRun = vi.fn();
    const setMessages = vi.fn();
    const setPlan = vi.fn();
    const paging = {
      reset: vi.fn(),
      loadInitial: vi.fn(async () => ({ messages: [], totalCost: 0, hasMore: false })),
      apply: vi.fn(),
    };
    const handlerRef = { current: () => ({}) };
    const activeIdRef = { current: 's1' as string | null };

    const { rerender, unmount } = renderHook(
      ({ focusMessageId }: { focusMessageId: string | null }) =>
        useSessionLoad({
          activeId: 's1',
          focusMessageId,
          activeIdRef,
          abortRef,
          handlerRef: handlerRef as never,
          paging: paging as never,
          setCurrentRun,
          setStreaming,
          setPlan,
          setMessages,
        }),
      { initialProps: { focusMessageId: 'm1' as string | null } },
    );

    await waitFor(() => expect(runsApi.latestRoot).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(paging.loadInitial).toHaveBeenCalledTimes(1));
    abortRef.current = newer;

    rerender({ focusMessageId: 'm2' });
    expect(newer.signal.aborted).toBe(false);
    expect(older.signal.aborted).toBe(false);
    expect(runsApi.latestRoot).toHaveBeenCalledTimes(1);
    expect(paging.loadInitial).toHaveBeenCalledTimes(1);
    expect(planApi.get).toHaveBeenCalledTimes(1);

    // 模拟装载完成后用户又发起新任务，替换共享 ref 中的控制器
    const latestSend = new AbortController();
    abortRef.current = latestSend;
    unmount();
    expect(latestSend.signal.aborted).toBe(false);
  });
});
