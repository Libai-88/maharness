import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { MaterialCapabilities, OcrRuntimeInfo } from '../../material-api';
import { materialApi } from '../../material-api';
import OcrBuiltinModels from '../settings/OcrBuiltinModels';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('../../material-api', () => ({
  materialApi: {
    installOcrModels: vi.fn(async () => ({ ok: true, status: { installed: true, modelDir: 'D:/m' } })),
    configureOcr: vi.fn(async () => ({ ok: true })),
    stopOcrProcess: vi.fn(async () => ({
      ok: true,
      runtime: {
        state: 'stopped',
        running: false,
        pid: null,
        modelDir: null,
        rssBytes: 0,
        rssMb: 0,
        activeJobs: 0,
        jobsCompleted: 0,
        idleMs: null,
        idleRemainingMs: null,
        startedAt: null,
      },
    })),
    uninstallOcrModels: vi.fn(async () => ({ ok: true, status: { installed: false, modelDir: 'D:/m' } })),
  },
}));

function makeCap(runtime: Partial<OcrRuntimeInfo>, installed = true): MaterialCapabilities {
  return {
    document: true,
    search: false,
    maxBytes: 1024,
    maxAttachments: 5,
    ocr: {
      image: true,
      pdf: true,
      status: 'ready',
      builtin: { installed, modelDir: 'D:/m' },
      config: { engine: 'auto', idleMs: 120000 },
      runtime: {
        state: 'stopped',
        running: false,
        pid: null,
        modelDir: 'D:/m',
        rssBytes: 0,
        rssMb: 0,
        activeJobs: 0,
        jobsCompleted: 0,
        idleMs: null,
        idleRemainingMs: null,
        startedAt: null,
        ...runtime,
      },
    },
  };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('内置 OCR 设置卡片：运行时状态、按需启停与卸载', () => {
  test('子进程未运行显示 0 内存占用、释放按钮禁用，且零后台轮询请求', () => {
    vi.useFakeTimers();
    const onRefresh = vi.fn(async () => {});
    render(<OcrBuiltinModels state={makeCap({})} onRefresh={onRefresh} />);
    expect(screen.getByTestId('ocr-runtime-state').textContent).toBe('未运行');
    expect(screen.getByTestId('ocr-runtime-text').textContent).toContain('0 内存占用');
    expect((screen.getByTestId('ocr-stop-process') as HTMLButtonElement).disabled).toBe(true);
    vi.advanceTimersByTime(20_000);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  test('空闲常驻展示内存 MB 与倒计时，点立即释放调用接口并立即刷新为未运行', async () => {
    const onRefresh = vi.fn(async () => {});
    render(
      <OcrBuiltinModels
        state={makeCap({ state: 'idle', running: true, pid: 4242, rssMb: 182.6, idleMs: 120000, idleRemainingMs: 95000 })}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.getByTestId('ocr-runtime-state').textContent).toBe('空闲常驻');
    expect(screen.getByTestId('ocr-runtime-text').textContent).toContain('182.6 MB');
    expect(screen.getByTestId('ocr-runtime-text').textContent).toContain('95s');
    fireEvent.click(screen.getByTestId('ocr-stop-process'));
    await waitFor(() => expect(screen.getByTestId('ocr-runtime-state').textContent).toBe('未运行'));
    expect(materialApi.stopOcrProcess).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalled();
  });

  test('切外部引擎与 idleMs=0 空闲态均触发对应配置和立即回收', async () => {
    const onRefresh = vi.fn(async () => {});
    const idleCap = makeCap({ state: 'idle', running: true, pid: 4242, rssMb: 180, idleMs: 120000, idleRemainingMs: 80000 });
    const { rerender } = render(<OcrBuiltinModels state={idleCap} onRefresh={onRefresh} />);
    fireEvent.change(screen.getByLabelText('引擎模式'), { target: { value: 'external' } });
    await waitFor(() => expect(materialApi.configureOcr).toHaveBeenCalledWith({ engine: 'external' }));
    await waitFor(() => expect(materialApi.stopOcrProcess).toHaveBeenCalledTimes(1));

    rerender(
      <OcrBuiltinModels
        state={makeCap({ state: 'idle', running: true, pid: 4242, rssMb: 180, idleMs: 120000, idleRemainingMs: 80000 })}
        onRefresh={onRefresh}
      />,
    );
    fireEvent.change(screen.getByLabelText('空闲保留'), { target: { value: '0' } });
    await waitFor(() => expect(materialApi.configureOcr).toHaveBeenCalledWith({ idleMs: 0 }));
    await waitFor(() => expect(materialApi.stopOcrProcess).toHaveBeenCalledTimes(2));
  });

  test('卸载模型需二次确认才调用接口，取消路径不触发删除', async () => {
    const onRefresh = vi.fn(async () => {});
    render(<OcrBuiltinModels state={makeCap({})} onRefresh={onRefresh} />);
    fireEvent.click(screen.getByTestId('ocr-uninstall-models'));
    expect(materialApi.uninstallOcrModels).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('button', { name: '确认删除模型文件' })).toBeNull();

    fireEvent.click(screen.getByTestId('ocr-uninstall-models'));
    fireEvent.click(screen.getByRole('button', { name: '确认删除模型文件' }));
    await waitFor(() => expect(materialApi.uninstallOcrModels).toHaveBeenCalledTimes(1));
    expect(onRefresh).toHaveBeenCalled();
  });
});
