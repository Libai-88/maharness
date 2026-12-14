import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../types';
import { createStreamHandlers, type StreamHandlerContext } from '../stream-handlers';

function harness(initial: ChatMessage[] = []) {
  let messages = initial;
  const context = {
    activeId: 's1',
    activeIdRef: { current: 's1' },
    messagesRef: { current: messages },
    pendingStreamRef: { current: null },
    traceIdsRef: { current: new Set<string>() },
    queueStreamText: vi.fn(),
    flushStreamBuffer: vi.fn(),
    clearTraceSteps: vi.fn(),
    setMessages: vi.fn((update: ChatMessage[] | ((previous: ChatMessage[]) => ChatMessage[])) => {
      messages = typeof update === 'function' ? update(messages) : update;
      context.messagesRef.current = messages;
    }),
    setSessions: vi.fn(),
    setCurrentRun: vi.fn(),
    setSquad: vi.fn(),
    setStreamStatus: vi.fn(),
    setBudgetHit: vi.fn(),
    setSessionCost: vi.fn(),
    setStreaming: vi.fn(),
    onApprovalFromStream: vi.fn(),
    refreshSessions: vi.fn(),
  } as unknown as StreamHandlerContext;
  return {
    context,
    handlers: createStreamHandlers(context, 'a1'),
    get messages() {
      return messages;
    },
  };
}

const assistant = (content = '', extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({
    id: 'a1',
    role: 'assistant',
    content,
    streaming: true,
    tools: [],
    narration: [],
    ts: 0,
    ...extra,
  }) as ChatMessage;

describe('createStreamHandlers', () => {
  it('工具开始时把已流出的正文挪进旁白并挂上 running 工具卡', () => {
    const test = harness([assistant('正在检查文件')]);
    test.handlers.onToolStart(undefined, 'read_file', { path: 'a.ts' });
    expect(test.messages[0].narration).toEqual(['正在检查文件']);
    expect(test.messages[0].content).toBe('');
    expect(test.messages[0].tools?.[0]).toMatchObject({ name: 'read_file', status: 'running' });
    expect(test.context.flushStreamBuffer).toHaveBeenCalled();
  });

  it('重试边界包含尚未冲刷的缓冲增量', () => {
    const test = harness([assistant('abc')]);
    test.context.pendingStreamRef.current = { id: 'a1', content: 'de', reasoning: 'xy' };
    const retry = test.handlers.onRetry;
    if (!retry) throw new Error('onRetry 未定义');
    retry('failover');
    expect(test.messages[0].retryFrom).toBe(5);
    expect(test.messages[0].retryFromReasoning).toBe(2);
    expect(test.context.setStreamStatus).toHaveBeenCalledWith('这条线路没接通，换一个再说一遍…');
  });

  it('用户停止时保留半句到旁白，并标记 stopped 而不是故障', () => {
    const test = harness([assistant('说到一半')]);
    test.handlers.onError('aborted', 'aborted');
    expect(test.messages[0]).toMatchObject({ content: '', stopped: true });
    expect(test.messages[0].narration).toEqual(['说到一半']);
    expect(test.messages[0].error).toBeUndefined();
    expect(test.context.setStreaming).toHaveBeenCalledWith(false);
  });

  it('完成时落全文、用量和成本，并累计会话成本', () => {
    const test = harness([assistant('')]);
    test.handlers.onDone({
      content: '最终答复',
      reasoning: '推理',
      usage: { input: 10, output: 20 },
      cost: 0.25,
      cached: true,
    });
    expect(test.messages[0]).toMatchObject({
      content: '最终答复',
      reasoning: '推理',
      streaming: false,
      usage: { input: 10, output: 20 },
      cost: 0.25,
      cached: true,
    });
    expect(test.context.setSessionCost).toHaveBeenCalled();
  });

  it('角色移交插入系统通知并刷新会话列表', () => {
    const test = harness([]);
    const handoff = test.handlers.onHandoff;
    if (!handoff) throw new Error('onHandoff 未定义');
    handoff('reviewer', '核对产物');
    expect(test.messages.at(-1)).toMatchObject({ role: 'system' });
    expect(test.messages.at(-1)?.content).toContain('reviewer');
    expect(test.context.refreshSessions).toHaveBeenCalled();
  });
});
