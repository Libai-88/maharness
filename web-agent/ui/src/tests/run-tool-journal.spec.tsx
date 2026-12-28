import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RunToolJournal from '../components/RunToolJournal';
import { runsApi, type RunTool } from '../run-api';
import {
  DEFAULT_TOOL_JOURNAL_FILTERS,
  filterToolJournal,
  formatToolDuration,
  formatToolTime,
  hasActiveToolJournalFilters,
  toolDurationMs,
  toolJournalStatusOptions,
  type ToolJournalFilters,
} from '../run-tool-journal';

afterEach(() => {
  vi.restoreAllMocks();
});

const tools: RunTool[] = [
  {
    id: 't1',
    name: 'read_file',
    status: 'succeeded',
    argsSummary: 'a.ts',
    version: '1.2.3',
    startedAt: 1000,
    finishedAt: 1200,
    sideEffect: 'read',
    sideEffectOutcome: 'none',
  },
  {
    id: 't2',
    name: 'write_file',
    status: 'succeeded',
    argsSummary: 'b.ts',
    startedAt: 2000,
    finishedAt: 2500,
    sideEffect: 'write',
    sideEffectOutcome: 'applied',
  },
  {
    id: 't3',
    name: 'powershell',
    status: 'failed',
    argsSummary: 'npm test',
    startedAt: 3000,
    finishedAt: 5000,
    sideEffect: 'write',
    sideEffectOutcome: 'not_started',
    failure: { code: 'COMMAND_FAILED', retryable: true, outcome: 'not_started' },
  },
  {
    id: 't4',
    name: 'http_fetch',
    status: 'unknown',
    argsSummary: 'GET https://example.com',
    startedAt: 1500,
    finishedAt: null,
    sideEffect: 'external',
    sideEffectOutcome: 'unknown',
  },
  {
    id: 't5',
    name: 'apply_patch',
    status: 'started',
    argsSummary: 'c.ts',
    startedAt: 4000,
    finishedAt: null,
    sideEffect: 'write',
    sideEffectOutcome: 'not_started',
  },
  { id: 't6', name: 'legacy_probe', status: 'queued', argsSummary: 'no side effect declared' },
];

const findTool = (id: string): RunTool => {
  const found = tools.find((tool) => tool.id === id);
  if (!found) throw new Error(`missing test tool ${id}`);
  return found;
};

const filters = (patch: Partial<ToolJournalFilters> = {}): ToolJournalFilters => ({ ...DEFAULT_TOOL_JOURNAL_FILTERS, ...patch });

describe('run-tool-journal 纯函数', () => {
  it('支持搜索、状态、副作用、失败信息组合筛选并拒绝空条件', () => {
    expect(filterToolJournal(tools, filters({ query: 'powershell' })).map((tool) => tool.id)).toEqual(['t3']);
    expect(filterToolJournal(tools, filters({ query: 'command_failed' })).map((tool) => tool.id)).toEqual(['t3']);
    expect(filterToolJournal(tools, filters({ query: '执行失败' })).map((tool) => tool.id)).toEqual(['t3']);
    expect(filterToolJournal(tools, filters({ query: 'write b.ts' })).map((tool) => tool.id)).toEqual(['t2']);
    expect(filterToolJournal(tools, filters({ status: 'failed' })).map((tool) => tool.id)).toEqual(['t3']);
    expect(filterToolJournal(tools, filters({ sideEffect: 'external' })).map((tool) => tool.id)).toEqual(['t4']);
    expect(filterToolJournal(tools, filters({ sideEffect: 'undeclared' })).map((tool) => tool.id)).toEqual(['t6']);
    expect(filterToolJournal(tools, filters({ failure: 'with-failure' })).map((tool) => tool.id)).toEqual(['t3']);
    expect(filterToolJournal(tools, filters({ failure: 'without-failure' })).map((tool) => tool.id)).toEqual([
      't1',
      't2',
      't4',
      't5',
      't6',
    ]);
    expect(filterToolJournal(tools, filters({ query: 'write', sideEffect: 'external' })).map((tool) => tool.id)).toEqual([]);
  });

  it('支持按开始时间与耗时排序，缺失值置后且保持稳定顺序', () => {
    expect(filterToolJournal(tools, filters({ sort: 'started-desc' })).map((tool) => tool.id)).toEqual([
      't5',
      't3',
      't2',
      't4',
      't1',
      't6',
    ]);
    expect(filterToolJournal(tools, filters({ sort: 'started-asc' })).map((tool) => tool.id)).toEqual(['t1', 't4', 't2', 't3', 't5', 't6']);
    expect(filterToolJournal(tools, filters({ sort: 'duration-desc' })).map((tool) => tool.id)).toEqual([
      't3',
      't2',
      't1',
      't4',
      't5',
      't6',
    ]);
    expect(filterToolJournal(tools, filters({ sort: 'duration-asc' })).map((tool) => tool.id)).toEqual([
      't1',
      't2',
      't3',
      't4',
      't5',
      't6',
    ]);
  });

  it('动态状态选项覆盖已知状态与未知扩展状态', () => {
    expect(toolJournalStatusOptions(tools)).toEqual(['succeeded', 'failed', 'started', 'unknown', 'queued']);
  });

  it('判断筛选是否激活并格式化耗时与时间', () => {
    expect(hasActiveToolJournalFilters(filters())).toBe(false);
    expect(hasActiveToolJournalFilters(filters({ query: '   ' }))).toBe(false);
    expect(hasActiveToolJournalFilters(filters({ query: 'x' }))).toBe(true);
    expect(hasActiveToolJournalFilters(filters({ sort: 'duration-desc' }))).toBe(true);
    expect(toolDurationMs(findTool('t1'))).toBe(200);
    expect(toolDurationMs(findTool('t4'))).toBeUndefined();
    expect(formatToolDuration(undefined)).toBe('耗时未记录');
    expect(formatToolDuration(500)).toBe('500 ms');
    expect(formatToolDuration(1500)).toBe('1.50 s');
    expect(formatToolDuration(12_000)).toBe('12.0 s');
    expect(formatToolTime(undefined)).toBe('未记录');
    expect(formatToolTime(null)).toBe('未记录');
    expect(formatToolTime(1000)).toMatch(/1970-01-01/);
  });
});

describe('RunToolJournal 组件', () => {
  it('筛选工具记录、展示计数、空态并可一键清除筛选', () => {
    render(<RunToolJournal runId="run-1" tools={tools} />);
    expect(screen.getByText('共 6 条')).toBeTruthy();
    expect(screen.getAllByTestId('tool-journal-item')).toHaveLength(6);
    const clear = screen.getByRole('button', { name: '清除筛选' });
    expect(clear).toHaveProperty('disabled', true);

    fireEvent.change(screen.getByLabelText('搜索工具执行记录'), { target: { value: 'npm test' } });
    expect(screen.getByText('显示 1 / 共 6 条')).toBeTruthy();
    expect(screen.getAllByTestId('tool-journal-item')).toHaveLength(1);
    expect(within(screen.getByTestId('tool-journal-item')).getByText(/powershell/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('按副作用筛选'), { target: { value: 'external' } });
    expect(screen.getByText('显示 0 / 共 6 条')).toBeTruthy();
    expect(screen.getByText('没有符合当前筛选条件的工具执行记录。')).toBeTruthy();

    const clearButtons = screen.getAllByRole('button', { name: '清除筛选' });
    const topClear = clearButtons[0];
    if (!topClear) throw new Error('missing clear filters button');
    fireEvent.click(topClear);
    expect(screen.getByText('共 6 条')).toBeTruthy();
    expect(screen.getAllByTestId('tool-journal-item')).toHaveLength(6);

    fireEvent.change(screen.getByLabelText('按状态筛选'), { target: { value: 'queued' } });
    expect(screen.getAllByTestId('tool-journal-item')).toHaveLength(1);
    expect(within(screen.getByTestId('tool-journal-item')).getByText(/legacy_probe/)).toBeTruthy();
  });

  it('展开详情展示调用 ID、时间、副作用与失败信息，并分页读取完整结果', async () => {
    const resultSpy = vi
      .spyOn(runsApi, 'result')
      .mockResolvedValueOnce({ content: 'line-1\n', nextOffset: 7 })
      .mockResolvedValueOnce({ content: 'line-2' });
    render(<RunToolJournal runId="run-1" tools={[findTool('t3')]} />);
    const item = screen.getByTestId('tool-journal-item');
    expect(item).toBeTruthy();
    expect(within(item).getByText('t3')).toBeTruthy();
    expect(within(item).getByText(/失败信息：错误码：COMMAND_FAILED/)).toBeTruthy();
    expect(within(item).getByText(/可按策略重试/)).toBeTruthy();
    expect(within(item).getByText(/声明副作用：/)).toBeTruthy();
    expect(within(item).getByText(/耗时：/)).toBeTruthy();

    fireEvent.click(within(item).getByRole('button', { name: '读取完整结果' }));
    expect(await within(item).findByText(/line-1/)).toBeTruthy();
    expect(resultSpy).toHaveBeenCalledWith('run-1', 't3', 0);
    fireEvent.click(within(item).getByRole('button', { name: '读取下一页' }));
    await waitFor(() => expect(resultSpy).toHaveBeenCalledWith('run-1', 't3', 7));
    expect(await within(item).findByText(/line-2/)).toBeTruthy();
  });

  it('进行中的工具禁用读取完整结果按钮', () => {
    render(<RunToolJournal runId="run-1" tools={[findTool('t5')]} />);
    const item = screen.getByTestId('tool-journal-item');
    const read = within(item).getByRole('button', { name: '读取完整结果' });
    expect(read).toHaveProperty('disabled', true);
    expect(within(item).getByText('工具尚未结束，暂不能读取结果')).toBeTruthy();
  });
});
