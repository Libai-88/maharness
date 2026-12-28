import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { materialApi, type Material } from '../material-api';
import { useComposerUpload } from '../hooks/useComposerUpload';

const { toastError, toastInfo } = vi.hoisted(() => ({ toastError: vi.fn(), toastInfo: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: toastError, info: toastInfo } }));

const material: Material = {
  id: 'mat-1',
  version: 'v1',
  name: 'notes.md',
  path: '/tmp/notes.md',
  format: 'markdown',
  size: 5,
  workspace: 'fixture',
  createdAt: 1,
};

function mdFile(name = 'notes.md', bytes = 'hello') {
  return new File([bytes], name, { type: 'text/markdown' });
}

describe('附件上传队列（LeiBox upload-tile 接入）', () => {
  beforeEach(() => {
    toastError.mockClear();
    toastInfo.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('真实上传完成后写入附件胶囊，瓦片停留一会儿自动回收', async () => {
    vi.useFakeTimers();
    vi.spyOn(materialApi, 'uploadWithProgress').mockResolvedValue(material);
    const { result } = renderHook(() => useComposerUpload('session-1', vi.fn()));
    await act(async () => {
      await result.current.uploadFiles([mdFile()]);
    });
    expect(result.current.uploading).toBe(true);
    expect(result.current.uploads).toHaveLength(1);
    const task = result.current.uploads[0];
    const progress = vi.fn();
    await act(async () => {
      await result.current.runUpload(task, progress, new AbortController().signal);
    });
    expect(result.current.uploading).toBe(false);
    expect(result.current.materials).toEqual([material]);
    expect(result.current.uploads[0].materialId).toBe(material.id);
    act(() => result.current.scheduleTileRemoval(task));
    act(() => {
      vi.advanceTimersByTime(1099);
    });
    expect(result.current.uploads).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.uploads).toHaveLength(0);
    expect(result.current.materials).toEqual([material]);
  });

  it('上传失败保留错误详情，瓦片拒绝退场后弹出准确提示', async () => {
    vi.spyOn(materialApi, 'uploadWithProgress').mockRejectedValue(new Error('测试上传限制'));
    const { result } = renderHook(() => useComposerUpload('session-1', vi.fn()));
    await act(async () => {
      await result.current.uploadFiles([mdFile('bad.pdf')]);
    });
    const task = result.current.uploads[0];
    await act(async () => {
      await result.current.runUpload(task, vi.fn(), new AbortController().signal).catch(() => undefined);
    });
    expect(result.current.uploading).toBe(false);
    act(() => result.current.removeUpload(task, 'rejected'));
    expect(result.current.uploads).toHaveLength(0);
    expect(result.current.materials).toHaveLength(0);
    expect(toastError).toHaveBeenCalledWith('bad.pdf 上传失败', { description: '测试上传限制' });
  });

  it('取消上传只回收任务；点叉移除已完成瓦片会同步移除附件', async () => {
    vi.spyOn(materialApi, 'uploadWithProgress').mockResolvedValue(material);
    const { result } = renderHook(() => useComposerUpload('session-1', vi.fn()));
    await act(async () => {
      await result.current.uploadFiles([mdFile()]);
    });
    const task = result.current.uploads[0];
    await act(async () => {
      await result.current.runUpload(task, vi.fn(), new AbortController().signal);
    });
    act(() => result.current.removeUpload(task, 'removed'));
    expect(result.current.uploads).toHaveLength(0);
    expect(result.current.materials).toHaveLength(0);

    await act(async () => {
      await result.current.uploadFiles([mdFile('another.md')]);
    });
    const pending = result.current.uploads[0];
    act(() => result.current.removeUpload(pending, 'cancelled'));
    expect(result.current.uploads).toHaveLength(0);
    expect(toastInfo).toHaveBeenCalledWith('已取消上传 another.md');
  });

  it('超过 10 个附件与超过 20 MB 的文件在发请求前拦截', async () => {
    const upload = vi.spyOn(materialApi, 'uploadWithProgress');
    const { result } = renderHook(() => useComposerUpload('session-1', vi.fn()));
    await act(async () => {
      await result.current.uploadFiles(Array.from({ length: 11 }, (_, i) => mdFile(`f${i}.md`)));
    });
    expect(result.current.uploads).toHaveLength(0);
    expect(toastError).toHaveBeenCalledWith('单次任务最多附加 10 个文件');
    const huge = mdFile('huge.bin');
    Object.defineProperty(huge, 'size', { value: 21 * 1024 * 1024 });
    await act(async () => {
      await result.current.uploadFiles([huge]);
    });
    expect(result.current.uploads).toHaveLength(0);
    expect(result.current.uploading).toBe(false);
    expect(toastError).toHaveBeenCalledWith('huge.bin 上传失败', { description: '单文件不能超过 20 MB' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('切换会话清空上传队列与附件草稿', async () => {
    vi.spyOn(materialApi, 'uploadWithProgress').mockResolvedValue(material);
    const { result, rerender } = renderHook(({ sessionKey }) => useComposerUpload(sessionKey, vi.fn()), {
      initialProps: { sessionKey: 'session-1' },
    });
    await act(async () => {
      await result.current.uploadFiles([mdFile()]);
    });
    expect(result.current.uploads).toHaveLength(1);
    rerender({ sessionKey: 'session-2' });
    expect(result.current.uploads).toHaveLength(0);
    expect(result.current.materials).toHaveLength(0);
    expect(result.current.uploading).toBe(false);
  });
});

class FakeXHR {
  static instances: FakeXHR[] = [];
  upload: { onprogress?: (event: ProgressEvent) => void } = {};
  status = 200;
  responseText = '';
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown;
  aborted = false;
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  constructor() {
    FakeXHR.instances.push(this);
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(key: string, value: string) {
    this.headers[key] = value;
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
}

describe('materialApi.uploadWithProgress', () => {
  beforeEach(() => {
    FakeXHR.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXHR);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('上传进度与响应回传真实材料', async () => {
    const progress = vi.fn();
    const promise = materialApi.uploadWithProgress(mdFile(), 'session-1', progress);
    const xhr = FakeXHR.instances[0];
    expect(xhr.method).toBe('POST');
    expect(xhr.url).toContain('/api/materials/import?name=notes.md&session=session-1');
    expect(xhr.headers['Content-Type']).toBe('application/octet-stream');
    xhr.upload.onprogress?.({ lengthComputable: true, total: 100, loaded: 40 } as ProgressEvent);
    expect(progress).toHaveBeenCalledWith(0.4);
    xhr.status = 200;
    xhr.responseText = JSON.stringify(material);
    xhr.onload?.();
    await expect(promise).resolves.toEqual(material);
    expect(progress).toHaveBeenLastCalledWith(1);
  });

  it('AbortSignal 取消请求并以 AbortError 拒绝', async () => {
    const controller = new AbortController();
    const promise = materialApi.uploadWithProgress(mdFile(), 'session-1', vi.fn(), controller.signal);
    const xhr = FakeXHR.instances[0];
    controller.abort();
    expect(xhr.aborted).toBe(true);
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('服务端错误响应保留后端 error 文案', async () => {
    const promise = materialApi.uploadWithProgress(mdFile('bad.pdf'), 'session-1', vi.fn());
    const xhr = FakeXHR.instances[0];
    xhr.status = 413;
    xhr.responseText = JSON.stringify({ error: '测试上传限制' });
    xhr.onload?.();
    await expect(promise).rejects.toThrow('测试上传限制');
  });
});
