import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../http';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function hangingFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    ),
  );
}

describe('api timeout', () => {
  it('GET 超时返回可识别的 REQUEST_TIMEOUT，并提示稍后重试', async () => {
    vi.useFakeTimers();
    hangingFetch();
    const pending = api('/api/slow', { timeoutMs: 15_000 });
    const assertion = expect(pending).rejects.toMatchObject({
      code: 'REQUEST_TIMEOUT',
      message: expect.stringContaining('请求超时（15 秒）'),
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
  });

  it('变更请求超时要提醒“可能已提交”，不诱导直接重复操作', async () => {
    vi.useFakeTimers();
    hangingFetch();
    const pending = api('/api/slow-write', { method: 'POST', timeoutMs: 60_000 });
    const assertion = expect(pending).rejects.toMatchObject({
      code: 'REQUEST_TIMEOUT',
      message: expect.stringContaining('可能已经提交'),
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
  });

  it('timeoutMs=0 时不设超时，正常响应不受影响', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })),
    );
    await expect(api<{ ok: boolean }>('/api/fast', { timeoutMs: 0 })).resolves.toEqual({ ok: true });
  });
});
