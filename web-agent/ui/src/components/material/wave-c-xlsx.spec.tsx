import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import XlsxRecalcBar from './XlsxRecalcBar';
import { materialApi, type Material } from '../../material-api';

const sheet: Material = {
  id: 'm-xlsx',
  name: '预算.xlsx',
  path: 'imports/m-xlsx/预算.xlsx',
  version: 'v1',
  format: 'xlsx',
  size: 2048,
  workspace: '/tmp',
  createdAt: 1,
};

describe('XlsxRecalcBar', () => {
  test('点击重算后调用 API、展示未支持项诚实说明并切换到新副本', async () => {
    const next: Material = { ...sheet, id: 'm-xlsx-recalc', version: 'v2', name: '预算-recalc.xlsx' };
    const spy = vi.spyOn(materialApi, 'recalcXlsx').mockResolvedValue({
      material: next,
      report: { formulaCount: 10, updated: 8, errorCount: 1, unsupportedCount: 1, circularCount: 0, durationMs: 123 },
    });
    const onCreated = vi.fn();
    render(<XlsxRecalcBar material={sheet} onCreated={onCreated} />);

    fireEvent.click(screen.getByTestId('xlsx-recalc-button'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(next));
    expect(spy).toHaveBeenCalledWith('m-xlsx', 'v1');
    expect(screen.getByTestId('xlsx-recalc-result').textContent).toContain('引擎未支持 1');
    expect(screen.getByTestId('xlsx-recalc-result').textContent).toContain('原件未改动');
    spy.mockRestore();
  });

  test('接口报错时展示中文错误且不切换材料', async () => {
    const spy = vi.spyOn(materialApi, 'recalcXlsx').mockRejectedValue(new Error('FILE_VERSION_CONFLICT'));
    const onCreated = vi.fn();
    render(<XlsxRecalcBar material={sheet} onCreated={onCreated} />);
    fireEvent.click(screen.getByTestId('xlsx-recalc-button'));
    await screen.findByRole('alert');
    expect(onCreated).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
