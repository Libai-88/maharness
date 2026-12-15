import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary } from '../components/AppErrorBoundary';

function Boom(): never {
  throw new Error('render-boom');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AppErrorBoundary', () => {
  it('渲染异常时给出可恢复页面，不把整页交给白屏', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <AppErrorBoundary>
        <Boom />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('页面遇到了一个错误')).toBeTruthy();
    expect(screen.getByText('重新加载')).toBeTruthy();
    expect(screen.getByText('复制诊断信息')).toBeTruthy();
  });

  it('页面级边界只坏当前页，并提供回到对话', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onBack = vi.fn();
    render(
      <AppErrorBoundary scope="view" onBack={onBack}>
        <Boom />
      </AppErrorBoundary>,
    );
    expect(screen.getByText('这个页面没有加载出来')).toBeTruthy();
    screen.getByText('回到对话').click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('resetKey 变化后自动清掉旧错误', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rerender } = render(
      <AppErrorBoundary scope="view" resetKey="a">
        <Boom />
      </AppErrorBoundary>,
    );
    expect(screen.getByText('这个页面没有加载出来')).toBeTruthy();
    rerender(
      <AppErrorBoundary scope="view" resetKey="b">
        <div>恢复后的页面</div>
      </AppErrorBoundary>,
    );
    await waitFor(() => expect(screen.getByText('恢复后的页面')).toBeTruthy());
  });
});
