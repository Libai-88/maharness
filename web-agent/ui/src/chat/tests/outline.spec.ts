import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../types';
import type { ChatRun, ChatTimelineItem } from '../model';
import { buildSessionOutline } from '../outline';

function message(partial: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role' | 'content'>): ChatMessage {
  return partial;
}

function run(partial: Partial<ChatRun['message']> = {}, extra: Partial<ChatRun> = {}): ChatRun {
  return {
    id: partial.id ?? 'run',
    message: message({ id: 'assistant', role: 'assistant', content: '答复', ...partial }),
    parts: [],
    streaming: false,
    cached: false,
    ...extra,
  };
}

describe('buildSessionOutline', () => {
  it('按用户提问首行生成标题并忽略时间线标记', () => {
    const timeline: ChatTimelineItem[] = [
      { kind: 'marker', id: 'time:1', marker: 'time', content: '刚刚', ts: 1 },
      {
        kind: 'turn',
        id: 'turn:u1',
        user: message({ id: 'u1', role: 'user', content: '  第一行目标  \n第二行细节，不应出现在标题里' }),
        runs: [run({ id: 'a1' })],
      },
    ];
    const outline = buildSessionOutline(timeline, { titleLimit: 12 });
    expect(outline).toEqual([{ id: 'turn:u1', anchorId: 'u1', title: '第一行目标', statusLabel: '完成', statusTone: 'muted' }]);
  });

  it('映射运行中、等待审批与各类终态', () => {
    const make = (id: string, runMessage: Partial<ChatRun['message']>, streaming = false, extra: Partial<ChatRun> = {}) =>
      ({
        kind: 'turn' as const,
        id: `turn:${id}`,
        user: message({ id, role: 'user', content: id }),
        runs: [run({ id: `a-${id}`, ...runMessage }, { streaming, ...extra })],
      }) satisfies ChatTimelineItem;
    const timeline: ChatTimelineItem[] = [
      make('running', { runId: 'live' }, true),
      make('approval', { runId: 'wait' }, true),
      make('verified', { taskVerification: { status: 'verified', objective: 'o', checks: [], evidence: [] } }),
      make('partial', { taskVerification: { status: 'partial', objective: 'o', checks: [], evidence: [] } }),
      make('verifyFailed', { taskVerification: { status: 'failed', objective: 'o', checks: [], evidence: [] } }),
      make('failed', { error: '模型超时' }),
      make('stopped', { stopped: true }),
    ];
    const outline = buildSessionOutline(timeline, { activeRunId: 'wait', waitingApproval: true });
    expect(outline.map((entry) => entry.statusLabel)).toEqual([
      '运行中',
      '等待审批',
      '验收通过',
      '部分完成',
      '验收未通过',
      '失败',
      '已停止',
    ]);
    expect(outline.map((entry) => entry.statusTone)).toEqual(['running', 'warning', 'success', 'warning', 'danger', 'danger', 'muted']);
  });

  it('无用户消息时优先用运行目标，其次正文首行或时间兜底', () => {
    const timeline: ChatTimelineItem[] = [
      {
        kind: 'turn',
        id: 'turn:auto1',
        runs: [
          run({
            id: 'auto-1',
            taskVerification: { status: 'verified', objective: '整理季度报告', checks: [], evidence: [] },
          }),
        ],
      },
      {
        kind: 'turn',
        id: 'turn:auto2',
        runs: [run({ id: 'auto-2', content: '正文里的自动化目标\n补充说明' })],
      },
      {
        kind: 'turn',
        id: 'turn:auto3',
        runs: [run({ id: 'auto-3', content: '', ts: new Date(2026, 11, 16, 9, 5).getTime() })],
      },
    ];
    const outline = buildSessionOutline(timeline);
    expect(outline.map((entry) => entry.title)).toEqual(['整理季度报告', '正文里的自动化目标', '12月16日 09:05']);
  });

  it('没有用户且没有运行时跳过空轮次', () => {
    const timeline: ChatTimelineItem[] = [{ kind: 'turn', id: 'turn:empty', runs: [] }];
    expect(buildSessionOutline(timeline)).toEqual([]);
  });
});
