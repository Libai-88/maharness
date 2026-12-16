import { describe, expect, it } from 'vitest';
import {
  automationHint,
  focusCandidates,
  formatItemMeta,
  formatWorkbenchDate,
  nextDueLabel,
  relativeRunTime,
  shortArtifactName,
  summarizeToday,
  todoSections,
} from '../workbench';
import type { WorkbenchItem } from '../workbench-api';

const item = (id: string, patch: Partial<WorkbenchItem> = {}): WorkbenchItem => ({
  id,
  title: `事项 ${id}`,
  lifecycle: 'todo',
  revision: 1,
  ...patch,
});

describe('workbench helpers', () => {
  it('把日期格式化为刊头组合，并在非法输入时安全兜底', () => {
    expect(formatWorkbenchDate('2026-12-16')).toEqual({ day: '16', monthLabel: '十二月', weekday: '周三', year: '2026' });
    expect(formatWorkbenchDate('2026-01-05')).toEqual({ day: '5', monthLabel: '一月', weekday: '周一', year: '2026' });
    expect(formatWorkbenchDate('invalid')).toEqual({ day: 'invalid', monthLabel: '今日', weekday: '', year: '' });
    expect(formatWorkbenchDate('')).toMatchObject({ day: '--', monthLabel: '今日' });
  });

  it('按真实数量生成今日节奏，不编造不存在的待办', () => {
    expect(
      summarizeToday({
        overdue: [item('a')],
        todayItems: [item('b'), item('c')],
        upcoming: [item('d')],
        unscheduled: [],
      }),
    ).toBe('逾期 1 件，今天 2 件，后面排了 1 件。');
    expect(summarizeToday({ overdue: [], todayItems: [], upcoming: [], unscheduled: [item('e')] })).toBe('另有 1 件未排期。');
    expect(summarizeToday({ overdue: [], todayItems: [], upcoming: [], unscheduled: [] })).toBe('今天没有排期，桌面很干净。');
  });

  it('待办按逾期、今天、即将到来、未排期分组并跳过空分组', () => {
    const sections = todoSections({
      overdue: [item('a')],
      todayItems: [],
      upcoming: [item('b')],
      unscheduled: [item('c')],
    });
    expect(sections.map((section) => section.key)).toEqual(['overdue', 'upcoming', 'unscheduled']);
    expect(sections.map((section) => section.title)).toEqual(['逾期', '即将到来', '未排期']);
    expect(sections.every((section) => section.items.length > 0)).toBe(true);
  });

  it('焦点候选优先逾期，其次今天、即将到来、未排期', () => {
    const candidates = focusCandidates({
      overdue: [item('a')],
      todayItems: [item('b')],
      upcoming: [item('c')],
      unscheduled: [item('d')],
    });
    expect(candidates.map((candidate) => candidate.item.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(candidates.map((candidate) => candidate.groupLabel)).toEqual(['逾期', '今天', '即将到来', '未排期']);
    expect(focusCandidates({ overdue: [], todayItems: [], upcoming: [], unscheduled: [] })).toEqual([]);
  });

  it('生成条目的日期、时间与备注摘要', () => {
    expect(formatItemMeta({ due: '2026-12-16', dueTime: '14:00', note: '带汇报提纲' })).toBe('2026-12-16 14:00 · 带汇报提纲');
    expect(formatItemMeta({ due: '2026-12-16' })).toBe('2026-12-16');
    expect(formatItemMeta({})).toBe('未排期');
  });

  it('相对时间按分钟、小时、昨天与日期分层，兼容秒级时间戳', () => {
    const now = new Date(2026, 11, 16, 15, 30).getTime();
    expect(relativeRunTime(now - 30_000, now)).toBe('刚刚');
    expect(relativeRunTime(now - 5 * 60_000, now)).toBe('5 分钟前');
    expect(relativeRunTime(now - 3 * 3_600_000, now)).toBe('3 小时前');
    expect(relativeRunTime(now - 26 * 3_600_000, now)).toBe('昨天');
    expect(relativeRunTime(new Date(2026, 11, 10, 9).getTime(), now)).toBe('12月10日');
    expect(relativeRunTime(Math.floor((now - 60_000) / 1000), now)).toBe('1 分钟前');
    expect(relativeRunTime(Number.NaN, now)).toBe('');
  });

  it('产物只展示文件名，兼容 Windows 与 POSIX 路径', () => {
    expect(shortArtifactName('outputs\\ui-polish-check.md')).toBe('ui-polish-check.md');
    expect(shortArtifactName('outputs/nested/report.pdf')).toBe('report.pdf');
    expect(shortArtifactName('README.md')).toBe('README.md');
    expect(shortArtifactName('')).toBe('');
  });

  it('自动化提示优先给下次时间与摘要，字段缺失时安全兜底', () => {
    expect(nextDueLabel(new Date(2026, 11, 18, 9).getTime())).toBe('下次 12月18日');
    expect(nextDueLabel(undefined)).toBeNull();
    expect(nextDueLabel(Number.NaN)).toBeNull();
    expect(automationHint({ prompt: '整理本周新增文件', nextDueAt: new Date(2026, 11, 18, 9).getTime() })).toBe(
      '下次 12月18日 · 整理本周新增文件',
    );
    expect(automationHint({ prompt: '  ' })).toBe('触发条件待补充');
    expect(automationHint({})).toBe('触发条件待补充');
  });
});
