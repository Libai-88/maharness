import { describe, expect, it } from 'vitest';
import type { Automation, AutomationOccurrence } from '../automation-api';
import { formatWaitDuration, retryPolicySummary } from '../automation-resilience-view';
import {
  automationCounts,
  automationStateView,
  formatTime,
  groupOccurrences,
  lastRunView,
  nextActiveAutomation,
  nextRunHint,
  occurrenceView,
  orderAutomations,
  triggerSummary,
  triggerTimeBlock,
} from '../automation-view';
import { buildTrigger, draftToCreateInput, emptyDraft, missingFormFields, toForm, triggerPreview } from '../automation-form';

function automation(id: string, patch: Partial<Automation> = {}): Automation {
  return {
    id,
    workspace: 'D:/workspace',
    createdBy: 'user',
    materials: [],
    name: id,
    prompt: '整理进展',
    state: 'active',
    approval: 'approved',
    revision: 1,
    trigger: { type: 'manual' },
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function occurrence(id: string, patch: Partial<AutomationOccurrence> = {}): AutomationOccurrence {
  return {
    id,
    automationId: 'a1',
    occurrenceKey: id,
    dueAt: new Date(2026, 11, 16, 9).getTime(),
    state: 'completed',
    updatedAt: 1,
    ...patch,
  };
}

describe('自动化时间与触发展示', () => {
  it('把时间格式化为今天、明天、昨天和跨年日期', () => {
    const now = new Date(2026, 11, 16, 12).getTime();
    expect(formatTime(new Date(2026, 11, 16, 9, 5).getTime(), now)).toBe('今天 09:05');
    expect(formatTime(new Date(2026, 11, 17, 9).getTime(), now)).toBe('明天 09:00');
    expect(formatTime(new Date(2026, 11, 15, 21).getTime(), now)).toBe('昨天 21:00');
    expect(formatTime(new Date(2027, 0, 3, 8, 30).getTime(), now)).toBe('2027年1月3日 08:30');
    expect(formatTime(Number.NaN, now)).toBe('未安排');
  });

  it('针对不同触发方式生成时间牌与摘要', () => {
    const schedule = triggerTimeBlock({ type: 'schedule', recurrence: 'weekly', time: '09:00', timeZone: 'Asia/Shanghai', dayOfWeek: 1 });
    expect(schedule).toMatchObject({ badge: '周期', primary: '09:00', secondary: '每周一' });
    expect(triggerSummary({ type: 'schedule', recurrence: 'monthly', time: '08:30', timeZone: 'Asia/Shanghai', dayOfMonth: 5 })).toBe(
      '每月 5 日 08:30 · Asia/Shanghai',
    );
    expect(triggerTimeBlock({ type: 'manual' })).toMatchObject({ primary: '随时', secondary: '手动触发' });
    expect(triggerTimeBlock({ type: 'file', path: '资料/报告.csv' })).toMatchObject({ primary: '监听', secondary: '报告.csv' });
    expect(triggerTimeBlock({ type: 'url', url: 'https://www.example.com/news' })).toMatchObject({ secondary: 'example.com' });
    expect(triggerTimeBlock({ type: 'once', at: new Date(2026, 11, 20, 14).getTime() })).toMatchObject({
      primary: '14:00',
      secondary: '12月20日',
    });
  });
});

describe('自动化状态与排序', () => {
  it('待确认覆盖其他状态，并统计活动数量', () => {
    const pending = automation('p', { state: 'draft', approval: 'pending' });
    expect(automationStateView(pending)).toMatchObject({ label: '待确认', tone: 'pending' });
    const list = [
      pending,
      automation('a', { state: 'active' }),
      automation('z', { state: 'paused' }),
      automation('d', { state: 'completed' }),
    ];
    expect(automationCounts(list)).toEqual({ active: 1, pending: 1, paused: 1, total: 4 });
  });

  it('待确认置顶，已启用按下一班升序，其余保持稳定', () => {
    const late = automation('late', { nextDueAt: 300 });
    const early = automation('early', { nextDueAt: 100 });
    const pending = automation('pending', { state: 'draft', approval: 'pending', nextDueAt: 50 });
    const paused = automation('paused', { state: 'paused', nextDueAt: 10 });
    expect(orderAutomations([paused, late, pending, early]).map((item) => item.id)).toEqual(['pending', 'early', 'late', 'paused']);
    expect(nextActiveAutomation([pending, late, early, paused])?.id).toBe('early');
  });

  it('根据状态与下次运行时间生成提示', () => {
    const now = new Date(2026, 11, 16, 12).getTime();
    expect(nextRunHint({ state: 'draft', approval: 'pending' })).toBe('确认后才会按计划开工');
    expect(nextRunHint({ state: 'paused', approval: 'approved' })).toBe('已暂停，恢复后继续排期');
    expect(nextRunHint({ state: 'active', approval: 'approved', nextDueAt: new Date(2026, 11, 17, 9).getTime() }, now)).toBe(
      '下次：明天 09:00',
    );
  });
});

describe('执行履历时间线', () => {
  it('按自动化分组并识别运行中、失败和缺失运行记录', () => {
    const running = occurrence('o1', { state: 'running', runId: 'r1', run: { status: 'running', sessionId: 's1' } });
    const missing = occurrence('o2', { state: 'failed', runMissing: true });
    const failed = occurrence('o3', { state: 'failed', run: { status: 'failed', sessionId: 's2', error: '模型超时' } });
    const grouped = groupOccurrences([running, missing, failed]);
    expect(grouped.get('a1')).toHaveLength(3);
    expect(occurrenceView(running)).toMatchObject({ tone: 'active', running: true });
    expect(occurrenceView(missing)).toMatchObject({ outcome: '运行记录已删除', tone: 'danger', running: false });
    expect(occurrenceView(failed)).toMatchObject({ outcome: '模型超时', tone: 'danger' });
    expect(lastRunView([running])).toMatchObject({ tone: 'active', error: null });
    expect(lastRunView([])).toEqual({ label: '尚未运行', error: null, tone: 'muted' });
  });

  it('等待重试显示原因与活跃态，重试策略摘要包含退避和补跑窗口', () => {
    const retrying = occurrence('o4', {
      state: 'retrying',
      attempts: 2,
      nextRetryAt: 1_000,
      reason: '第 2/3 次尝试失败：模型超时；2 分钟后自动重试',
    });
    expect(occurrenceView(retrying)).toMatchObject({
      tone: 'active',
      running: false,
      outcome: '第 2/3 次尝试失败：模型超时；2 分钟后自动重试',
    });
    expect(formatWaitDuration(45_000)).toBe('45 秒');
    expect(formatWaitDuration(7_200_000)).toBe('2 小时');
    expect(retryPolicySummary({})).toBe('失败不自动重试 · 1 天内可补跑');
    expect(
      retryPolicySummary({
        retryPolicy: { maxAttempts: 3, backoffMs: 60_000, backoffMultiplier: 2 },
        misfireGraceMs: 0,
      }),
    ).toBe('失败重试 3 次（1 分钟 × 2 退避） · 不补跑');
  });
});

describe('自动化起草台纯函数', () => {
  it('列出缺失项，模板预填后可以补全', () => {
    const form = emptyDraft();
    expect(missingFormFields(form)).toEqual(['名称', '要执行的任务', '运行时间']);
    form.name = '每日晚间收尾';
    form.prompt = '回顾今天的记录';
    form.kind = 'schedule';
    form.recurrence = 'monthly';
    form.dayOfMonth = '32';
    expect(missingFormFields(form)).toEqual(['每月日期']);
    form.dayOfMonth = '5';
    expect(missingFormFields(form)).toEqual([]);
    expect(triggerPreview(form)).toMatchObject({ ready: true });
  });

  it('生成触发条件并转换回表单', () => {
    const form = {
      ...emptyDraft(),
      name: '每周整理',
      prompt: '整理本周进展',
      kind: 'schedule' as const,
      recurrence: 'weekly' as const,
      time: '09:00',
      timeZone: 'Asia/Shanghai',
      dayOfWeek: '1',
    };
    const trigger = buildTrigger(form);
    expect(trigger).toEqual({ type: 'schedule', recurrence: 'weekly', time: '09:00', timeZone: 'Asia/Shanghai', dayOfWeek: 1 });
    const item = automation('a1', { name: form.name, prompt: form.prompt, trigger });
    expect(toForm(item)).toMatchObject({ name: form.name, kind: 'schedule', recurrence: 'weekly', time: '09:00', dayOfWeek: '1' });
    expect(() => buildTrigger({ ...emptyDraft(), kind: 'url', url: ' ' })).toThrow('请填写要监控的公开网址');
    expect(triggerPreview({ ...emptyDraft(), kind: 'file' })).toMatchObject({ ready: false });
    expect(triggerPreview({ ...emptyDraft(), kind: 'manual' })).toMatchObject({ ready: true });
  });

  it('校验重试与补跑策略并随输入序列化、回填', () => {
    const invalid = { ...emptyDraft(), retryMaxAttempts: '9', retryBackoffSec: '-1', retryBackoffMultiplier: '0' };
    expect(missingFormFields(invalid)).toEqual(expect.arrayContaining(['重试次数', '重试等待', '退避倍率']));
    const form = {
      ...emptyDraft(),
      name: '失败重试任务',
      prompt: '继续整理',
      kind: 'manual' as const,
      retryMaxAttempts: '3',
      retryBackoffSec: '30',
      retryBackoffMultiplier: '2.5',
      misfireGraceMs: '3600000',
    };
    const input = draftToCreateInput(form);
    expect(input.retryPolicy).toEqual({ maxAttempts: 3, backoffMs: 30_000, backoffMultiplier: 2.5 });
    expect(input.misfireGraceMs).toBe(3_600_000);
    const item = automation('a2', { ...input, trigger: input.trigger });
    expect(toForm(item)).toMatchObject({
      retryMaxAttempts: '3',
      retryBackoffSec: '30',
      retryBackoffMultiplier: '2.5',
      misfireGraceMs: '3600000',
    });
  });
});
