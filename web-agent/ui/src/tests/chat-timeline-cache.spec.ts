import { describe, expect, it } from 'vitest';
import { buildChatTimeline, type ChatTurn } from '../chat/model';
import { buildVirtualRows } from '../chat/virtual-rows';
import type { ChatMessage } from '../types';

function makeHistory(turns: number): ChatMessage[] {
  const list: ChatMessage[] = [];
  for (let i = 0; i < turns; i++) {
    list.push({ id: `u${i}`, role: 'user', content: `问题 ${i}`, ts: 1000 + i * 2000 });
    list.push({ id: `a${i}`, role: 'assistant', content: `回答 ${i} 的正文内容`, ts: 1001 + i * 2000 });
  }
  return list;
}

describe('聊天时间线结构共享', () => {
  it('120 帧流式追加只改最后一条消息时，已完成 turn / run / parts / virtualRow 引用保持不变', () => {
    let messages = makeHistory(30);
    const streaming: ChatMessage = { id: 'a-live', role: 'assistant', content: '', streaming: true, ts: 9999 };
    messages.push(streaming);

    let prevTimeline = buildChatTimeline(messages, '生成中');
    let prevRows = buildVirtualRows(prevTimeline, false);
    let sharedTurns = 0;
    let sharedRuns = 0;
    let sharedRows = 0;
    const frames = 120;

    for (let frame = 1; frame <= frames; frame++) {
      messages = [...messages.slice(0, -1), { ...streaming, content: `流式输出 ${frame} ${'字'.repeat(frame % 20)}` }];
      const nextTimeline = buildChatTimeline(messages, '生成中');
      const nextRows = buildVirtualRows(nextTimeline, false);
      const prevTurns = prevTimeline.filter((item): item is ChatTurn => item.kind === 'turn');
      const nextTurns = nextTimeline.filter((item): item is ChatTurn => item.kind === 'turn');
      for (let i = 0; i < prevTurns.length - 1; i++) {
        if (prevTurns[i] === nextTurns[i]) sharedTurns += 1;
      }
      const prevRuns = prevTurns.flatMap((turn) => turn.runs).filter((run) => run.message.id !== 'a-live');
      const nextRuns = nextTurns.flatMap((turn) => turn.runs).filter((run) => run.message.id !== 'a-live');
      for (let i = 0; i < prevRuns.length; i++) {
        if (prevRuns[i] === nextRuns[i] && prevRuns[i].parts === nextRuns[i].parts) sharedRuns += 1;
      }
      let expectedRows = 0;
      for (let i = 0; i < prevRows.length; i++) {
        const r = prevRows[i];
        if (r.kind === 'run' && r.run.message.id === 'a-live') continue;
        expectedRows += 1;
        if (prevRows[i] === nextRows[i]) sharedRows += 1;
      }
      expect(sharedTurns).toBe(frame * (prevTurns.length - 1));
      expect(sharedRuns).toBe(frame * prevRuns.length);
      expect(sharedRows).toBe(frame * expectedRows);
      prevTimeline = nextTimeline;
      prevRows = nextRows;
    }
  });

  it('即使 assistant 消息对象被原地修改正文，也不返回过期 parts 缓存', () => {
    const msg: ChatMessage = { id: 'a1', role: 'assistant', content: '第一版正文', ts: 1 };
    const first = buildChatTimeline([msg]);
    const firstTurn = first.find((item): item is ChatTurn => item.kind === 'turn');
    expect(firstTurn).toBeTruthy();
    msg.content = '第二版正文';
    const second = buildChatTimeline([msg]);
    const secondTurn = second.find((item): item is ChatTurn => item.kind === 'turn');
    if (!firstTurn || !secondTurn) throw new Error('缺少 assistant turn');
    const textPart = secondTurn.runs[0].parts.find((part) => part.kind === 'text');
    expect(textPart && 'text' in textPart ? textPart.text : '').toBe('第二版正文');
    expect(secondTurn.runs[0].parts).not.toBe(firstTurn.runs[0].parts);
  });
});
