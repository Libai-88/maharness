import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../types';

const counters = vi.hoisted(() => ({
  orb: 0,
  banners: 0,
  textarea: 0,
  thread: 0,
  staticCatalog: {
    models: [],
    plugins: [],
    pluginDiagnostics: [],
    providers: [],
  },
}));

vi.mock('../components/SessionStatusOrb', () => ({
  default: () => {
    counters.orb += 1;
    return null;
  },
}));

vi.mock('../components/chat/ChatBanners', () => ({
  default: () => {
    counters.banners += 1;
    return null;
  },
}));

vi.mock('../components/LegacyCheckpoint', () => ({ default: () => null }));
vi.mock('../hooks/useCards', () => ({ useCards: () => ({ cards: [], respond: vi.fn() }) }));

vi.mock('../hooks/useAppCatalog', () => ({
  useAppCatalog: () => ({
    ...counters.staticCatalog,
    load: async () => ({ models: [] }),
    pluginAction: vi.fn(),
    refreshProviders: async () => undefined,
  }),
}));
vi.mock('../hooks/useAppEvents', () => ({ useAppEvents: () => undefined }));
vi.mock('../hooks/use-app-bootstrap', () => ({
  bootstrap: async () => undefined,
  useInitialBootstrap: () => undefined,
  usePreloadSecondaryViews: () => undefined,
}));
vi.mock('../hooks/useTraceStats', () => ({ useTraceStats: () => ({ traceStats: null, refreshTraceStats: vi.fn(async () => undefined) }) }));

type CapturedAppViewProps = Record<string, unknown> & { onTraceOpenChange: (open: boolean) => void };
const appViewSnapshots: CapturedAppViewProps[] = [];
vi.mock('../components/AppView', () => ({
  default: (props: CapturedAppViewProps) => {
    appViewSnapshots.push(props);
    return null;
  },
}));

vi.mock('../components/chat/StaticChatThread', () => ({
  default: () => {
    counters.thread += 1;
    return <div data-testid="static-thread-probe" />;
  },
}));

vi.mock('@/components/ui/input-group', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const InputGroupTextarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>((props, ref) => {
    counters.textarea += 1;
    return <textarea {...props} ref={ref} />;
  });
  return { ...actual, InputGroupTextarea };
});

import SessionHeader from '../components/SessionHeader';
import ChatView from '../components/ChatView';
import App from '../App';
import { useProjectSelection } from '../hooks/use-project-selection';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  localStorage.clear();
  counters.orb = 0;
  counters.banners = 0;
  counters.textarea = 0;
  counters.thread = 0;
  appViewSnapshots.length = 0;
});

describe('流式与非消息子树渲染隔离', () => {
  it('SessionHeader 在父组件 60 次无关重渲下自身重渲 ≤2 次（memo 生效）', () => {
    const outlineRef = vi.fn();
    const props = {
      liveState: 'open' as const,
      streaming: true,
      activity: null,
      streamStatus: null,
      groupMemberCount: 0,
      outlineSlotRef: outlineRef,
    };
    const view = (tick: number) => (
      <div data-tick={tick}>
        <SessionHeader {...props} />
      </div>
    );
    const { rerender } = render(view(0));
    const afterMount = counters.orb;
    for (let i = 1; i <= 60; i++) {
      act(() => {
        rerender(view(i));
      });
    }
    const delta = counters.orb - afterMount;
    expect(delta, `SessionHeader 内部组件重渲 ${delta} 次`).toBeLessThanOrEqual(2);
  });

  it('60 帧消息流式更新持续重渲 ChatView，但 ChatComposer 几乎零重渲', () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    const onApproval = vi.fn();
    const approvals: never[] = [];
    const models: never[] = [];
    const base = {
      streaming: true,
      onSend,
      onStop,
      hasModels: true,
      approvals,
      onApproval,
      plan: null,
      models,
      sessionKey: 's1',
      activeRun: null,
    };
    const initial: ChatMessage[] = [{ id: 'm1', role: 'assistant', content: '0', ts: 1 }];
    const { rerender } = render(<ChatView {...base} messages={initial} />);
    const bannersAfterMount = counters.banners;
    const textareaAfterMount = counters.textarea;

    for (let i = 1; i <= 60; i++) {
      const next: ChatMessage[] = [{ id: 'm1', role: 'assistant', content: `片段${i}`, ts: 1 }];
      act(() => {
        rerender(<ChatView {...base} messages={next} />);
      });
    }

    const viewFrames = counters.banners - bannersAfterMount;
    const composerRenders = counters.textarea - textareaAfterMount;
    // 阳性对照：ChatView 确实被 60 帧流式更新持续驱动重渲（排除测试根本没触发更新的假绿）。
    expect(viewFrames).toBeGreaterThanOrEqual(60);
    expect(composerRenders, `60 帧流式期间 ChatComposer 重渲了 ${composerRenders} 次`).toBeLessThanOrEqual(4);
  });

  it('输入框连续打字 20 个字符时消息时间线子树 ChatThread 不跟着重渲', () => {
    const props = {
      streaming: false,
      onSend: vi.fn(),
      onStop: vi.fn(),
      hasModels: true,
      approvals: [],
      onApproval: vi.fn(),
      plan: null,
      models: [],
      sessionKey: 'typing-session',
      activeRun: null,
    };
    render(<ChatView {...props} messages={[{ id: 'u1', role: 'user', content: '你好', ts: 1 }]} />);
    const textarea = screen.getByRole('textbox', { name: '消息' }) as HTMLTextAreaElement;
    const threadAfterMount = counters.thread;

    for (let i = 1; i <= 20; i++) {
      fireEvent.change(textarea, { target: { value: 'hello'.slice(0, (i % 5) + 1) + i } });
    }

    expect(textarea.value.length).toBeGreaterThan(0);
    const threadRenders = counters.thread - threadAfterMount;
    expect(threadRenders, `打字期间 ChatThread 重渲了 ${threadRenders} 次`).toBeLessThanOrEqual(2);
  });

  it('useProjectSelection 的 projectViewProps / projectPicker / 过滤后 sessions 在父重渲时引用稳定', () => {
    const projects = [{ id: 'p1', name: '项目一', path: 'D:/p1' }] as never[];
    const sessions = [{ id: 's1', workspaceId: 'p1', workspace: 'D:/p1' }] as never[];
    const stableCallbacks = {
      setProjectId: vi.fn(),
      mergeProject: vi.fn(),
      selectSession: vi.fn(async () => undefined),
      resetSessionView: vi.fn(),
      setActiveId: vi.fn(),
      onTab: vi.fn(),
      onProjectScopeChange: vi.fn(async () => null),
    };
    const { result, rerender } = renderHook(() =>
      useProjectSelection({
        projects,
        projectId: 'p1',
        currentSession: sessions[0],
        sessions,
        ...stableCallbacks,
      }),
    );
    const first = result.current.projectViewProps;
    for (let i = 0; i < 20; i++) rerender();
    expect(result.current.projectViewProps).toBe(first);
    expect(result.current.projectViewProps.projectPicker).toBe(first.projectPicker);
    expect(result.current.projectViewProps.sessions).toBe(first.sessions);
  });

  it('App 反复重渲时传给 Sidebar 的回调 props 引用恒定（不击穿 Sidebar memo）', async () => {
    render(<App />);
    await act(async () => {
      await Promise.resolve();
    });
    const before = appViewSnapshots[0]!;
    act(() => {
      before.onTraceOpenChange(true);
    });
    act(() => {
      before.onTraceOpenChange(false);
    });
    for (let i = 0; i < 10; i++) {
      act(() => {
        before.onTraceOpenChange(true);
      });
      act(() => {
        before.onTraceOpenChange(false);
      });
    }
    const later = appViewSnapshots[appViewSnapshots.length - 1]!;
    for (const key of [
      'onLoadMoreSessions',
      'onSelectSession',
      'onCreateSession',
      'onDeleteSession',
      'onArchiveSession',
      'onPinSession',
      'onRenameSession',
      'onBatchDelete',
      'onBatchArchive',
      'projectPicker',
    ]) {
      expect(later[key], `${key} 引用在 App 重渲间发生了变化`).toBe(before[key]);
    }
  });
});
