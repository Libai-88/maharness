import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatComposer } from '../hooks/useChatComposer';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    commandsApi: {
      ...actual.commandsApi,
      list: vi.fn(async () => ({
        commands: [
          { name: 'compact', usage: '/compact', description: '压缩上下文，节省 token', source: 'builtin' },
          { name: 'clear', usage: '/clear', description: '清空当前会话', source: 'builtin' },
          { name: 'review', usage: '/review', description: '代码审查与质量检查', source: 'builtin' },
        ],
      })),
    },
  };
});

function keyEvent(key: string, selectionStart = 0): React.KeyboardEvent<HTMLTextAreaElement> {
  return {
    key,
    keyCode: 0,
    nativeEvent: { isComposing: false },
    preventDefault: vi.fn(),
    currentTarget: { selectionStart },
  } as unknown as React.KeyboardEvent<HTMLTextAreaElement>;
}

function setup(initialSession = 'A') {
  return renderHook(
    ({ sessionKey }: { sessionKey?: string }) => useChatComposer({ onSend: vi.fn(), onStop: vi.fn(), streaming: false, sessionKey }),
    { initialProps: { sessionKey: initialSession } },
  );
}

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('输入框草稿隔离与持久化', () => {
  it('A 会话草稿不会串到 B 会话；切回 A 草稿恢复；刷新（重新挂载）后草稿仍在', () => {
    const first = setup('A');
    act(() => first.result.current.setInput('A 写到一半的草稿'));
    first.rerender({ sessionKey: 'B' });
    expect(first.result.current.input).toBe('');

    act(() => first.result.current.setInput('B 的草稿'));
    first.rerender({ sessionKey: 'A' });
    expect(first.result.current.input).toBe('A 写到一半的草稿');
    first.unmount();

    const remountA = setup('A');
    expect(remountA.result.current.input).toBe('A 写到一半的草稿');
    remountA.unmount();
  });

  it('发送消息后清空当前会话草稿，不残留到重挂载', async () => {
    const { result, unmount } = setup('A');
    act(() => result.current.setInput('马上要发的内容'));
    await act(async () => {
      await result.current.submit();
    });
    expect(result.current.input).toBe('');
    unmount();
    const remount = setup('A');
    expect(remount.result.current.input).toBe('');
    remount.unmount();
  });
});

describe('方向键历史翻页与多行光标保护', () => {
  async function submitThree() {
    const h = setup('A');
    for (const text of ['第一条', '第二条', '第三条']) {
      act(() => h.result.current.setInput(text));
      await act(async () => {
        await h.result.current.submit();
      });
    }
    return h;
  }

  it('连续 ArrowUp 能一路翻到最早一条，连续 ArrowDown 回到最新并恢复原草稿', async () => {
    const h = await submitThree();
    act(() => h.result.current.setInput('尚未发出的草稿'));
    act(() => h.result.current.onKeyDown(keyEvent('ArrowUp', 8)));
    expect(h.result.current.input).toBe('第三条');
    act(() => h.result.current.onKeyDown(keyEvent('ArrowUp', 3)));
    expect(h.result.current.input).toBe('第二条');
    act(() => h.result.current.onKeyDown(keyEvent('ArrowUp', 3)));
    expect(h.result.current.input).toBe('第一条');
    act(() => h.result.current.onKeyDown(keyEvent('ArrowDown', 3)));
    expect(h.result.current.input).toBe('第二条');
    act(() => h.result.current.onKeyDown(keyEvent('ArrowDown', 3)));
    expect(h.result.current.input).toBe('第三条');
    act(() => h.result.current.onKeyDown(keyEvent('ArrowDown', 3)));
    expect(h.result.current.input).toBe('尚未发出的草稿');
    h.unmount();
  });

  it('历史记录刷新后仍可用（localStorage 持久化）；多行第二行光标处按 ↑ 不劫持编辑', async () => {
    const h = await submitThree();
    h.unmount();
    const fresh = setup('A');
    act(() => fresh.result.current.setInput('第一行\n第二行正在改'));
    act(() => fresh.result.current.onKeyDown(keyEvent('ArrowUp', 5)));
    expect(fresh.result.current.input).toBe('第一行\n第二行正在改');

    act(() => fresh.result.current.setInput(''));
    act(() => fresh.result.current.onKeyDown(keyEvent('ArrowUp', 0)));
    expect(fresh.result.current.input).toBe('第三条');
    fresh.unmount();
  });
});

describe('斜杠命令模糊与中文描述匹配', () => {
  it('支持名称子串、中文描述与子序列匹配，前缀精确匹配排最前', async () => {
    const { result } = setup('A');
    await waitFor(() => expect(result.current.commands.length).toBe(3));

    act(() => result.current.setInput('/ompa'));
    expect(result.current.matched.map((c) => c.name)).toContain('compact');

    act(() => result.current.setInput('/压缩'));
    expect(result.current.matched.map((c) => c.name)).toEqual(['compact']);

    act(() => result.current.setInput('/cmp'));
    expect(result.current.matched.map((c) => c.name)).toContain('compact');
  });

  it('接口命令缺 usage/description 字段时输入非空前缀不崩溃且可按名称匹配', async () => {
    const { filterCommands } = await import('../chat/composer-storage');
    const commands = [
      { name: 'help', source: 'builtin' },
      { name: 'model', usage: '<名称>', description: '切换模型', source: 'builtin' },
    ] as Parameters<typeof filterCommands>[1];
    expect(() => filterCommands('/he', commands)).not.toThrow();
    expect(filterCommands('/he', commands).map((c) => c.name)).toEqual(['help']);
    expect(filterCommands('/模型', commands).map((c) => c.name)).toEqual(['model']);
    expect(filterCommands('/he', undefined as unknown as Parameters<typeof filterCommands>[1])).toEqual([]);
  });
});

describe('新会话草稿携带迁移', () => {
  it('未分配会话 id 时输入的草稿在会话创建落地后保留，切到其它已有会话仍严格隔离', () => {
    const first = setup('');
    act(() => first.result.current.setInput('首会话就绪前输入的草稿'));
    first.rerender({ sessionKey: 'first-session' });
    expect(first.result.current.input).toBe('首会话就绪前输入的草稿');
    // 草稿已迁移到新会话桶，不会残留污染下次新会话
    first.rerender({ sessionKey: 'B' });
    expect(first.result.current.input).toBe('');
    first.rerender({ sessionKey: 'first-session' });
    expect(first.result.current.input).toBe('首会话就绪前输入的草稿');
  });
});
