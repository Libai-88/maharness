import { describe, expect, it } from 'vitest';
import { buildChatTimeline, type ChatPart, type ChatTurn } from '../chat/model';
import type { ChatMessage } from '../types';

describe('chat model 失败重试信息', () => {
  it('失败气泡保留本次请求的幂等键，供“再试一次”复用', () => {
    const message: ChatMessage = {
      id: 'a1',
      role: 'assistant',
      content: '',
      error: '网络中断',
      requestKey: 'retry-key-1',
      ts: 1,
    };
    const timeline = buildChatTimeline([message]);
    const turn = timeline.find((item): item is ChatTurn => item.kind === 'turn');
    const failure = turn?.runs[0].parts.find((part): part is Extract<ChatPart, { kind: 'failure' }> => part.kind === 'failure');
    expect(failure?.requestKey).toBe('retry-key-1');
  });
});
