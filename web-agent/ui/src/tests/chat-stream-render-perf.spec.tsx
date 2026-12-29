import { render } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { useState, act } from 'react';
import { buildChatTimeline } from '../chat/model';
import ChatThread from '../components/chat/ChatThread';
import type { ChatThreadProps } from '../components/chat/chat-thread-types';
import type { ChatMessage } from '../types';

const counters = vi.hoisted(() => ({ historicalActivity: 0, userMessage: 0 }));

vi.mock('../components/chat/ActivityLog', () => ({
  ActivityLog: ({ parts, streaming }: { parts: { id: string }[]; streaming: boolean }) => {
    if (!streaming) counters.historicalActivity += 1;
    return <div data-testid="mock-activity" data-count={parts.length} />;
  },
  MemberSpeech: () => null,
}));

vi.mock('../components/chat/UserMessageFooter', () => ({
  UserMessageFooter: () => <div data-testid="mock-user-footer" />,
}));

vi.mock('../components/Markdown', () => ({
  default: ({ text }: { text: string }) => <div data-testid="mock-md">{text}</div>,
}));

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
    root = null;
    rootMargin = '';
    thresholds = [];
  } as unknown as typeof IntersectionObserver;
  Element.prototype.scrollIntoView = () => undefined;
});

const noopStr = (_text: string) => undefined;
const noopPat = (_id: string) => undefined;
const noopQuote = () => undefined;
const noopRemove = (_id: string) => undefined;
const noopDraft = (_text: string) => undefined;

let advanceFrame: (frame: number) => void = () => undefined;

function Harness({ initialMessages, stableProps }: { initialMessages: ChatMessage[]; stableProps: ChatThreadProps }) {
  const [messages, setMessages] = useState(initialMessages);
  advanceFrame = (frame: number) => {
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      return [...prev.slice(0, -1), { ...last, content: `第 ${frame} 帧流式输出 ${'内容'.repeat(frame % 15)}` }];
    });
  };
  return <ChatThread {...stableProps} timeline={buildChatTimeline(messages, '生成中')} streaming />;
}

describe('流式渲染下历史气泡 memo 链路', () => {
  it('80 帧流式帧只重渲活动气泡，历史 run 的 ActivityLog 零额外渲染', () => {
    const history: ChatMessage[] = [];
    for (let i = 0; i < 20; i++) {
      history.push({ id: `u${i}`, role: 'user', content: `历史问题 ${i}`, ts: i * 10 });
      history.push({ id: `a${i}`, role: 'assistant', content: `历史回答 ${i}`, ts: i * 10 + 1 });
    }
    history.push({ id: 'a-live', role: 'assistant', content: '', streaming: true, ts: 9999 });

    const stableProps: ChatThreadProps = {
      timeline: [],
      hasModels: true,
      onSend: noopStr,
      onDraft: noopDraft,
      canResend: false,
      onResend: noopStr,
      modelTag: 'test-model',
      onPat: noopPat,
      onQuote: noopQuote,
      onRemove: noopRemove,
      greet: '你好',
      streaming: true,
    };

    render(<Harness initialMessages={history} stableProps={stableProps} />);
    act(() => advanceFrame(0));
    counters.historicalActivity = 0;

    for (let frame = 1; frame <= 80; frame++) {
      act(() => advanceFrame(frame));
    }
    expect(counters.historicalActivity).toBe(0);
  });
});
