import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionBranchApi } from '../session-branch-api';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('sessionBranchApi.download', () => {
  it('按格式请求导出、使用响应文件名，并延迟回收 Blob URL（避免 Linux CI 下载取消）', async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => 'blob:mock-session');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clicks: Array<{ href: string; download: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push({ href: this.href, download: this.download });
    });
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ format: 'maharness.session.v1' }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="session-abc.json"' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await sessionBranchApi.download('abc', 'json');

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/abc/export?format=json',
      expect.objectContaining({ headers: expect.any(Object) }),
    );
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clicks).toEqual([{ href: 'blob:mock-session', download: 'session-abc.json' }]);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-session');
  });

  it('后端返回错误时抛出可读消息，不创建下载', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: '导出格式仅支持 markdown / json' }), { status: 400 })),
    );
    await expect(sessionBranchApi.download('abc', 'markdown')).rejects.toThrow('导出格式仅支持 markdown / json');
  });
});
