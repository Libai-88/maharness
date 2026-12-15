import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import Workbench from './Workbench';

beforeAll(() => {
  window.matchMedia =
    window.matchMedia ||
    ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }));
});

describe('Workbench 基础渲染', () => {
  it('渲染工作台主容器与页面标题', async () => {
    render(<Workbench />);
    const main = await screen.findByTestId('workbench-view');
    expect(within(main).getAllByRole('heading').length).toBeGreaterThan(0);
  });

  it('顶栏专注按钮可打开番茄钟', async () => {
    render(<Workbench />);
    await screen.findByTestId('workbench-view');
    const header = screen.getAllByRole('banner')[0];
    fireEvent.click(within(header).getByRole('button', { name: /专注/ }));
    expect(await screen.findByRole('timer')).toBeInstanceOf(HTMLElement);
  });
});
