import { describe, expect, it } from 'vitest';
import { parseRailReads } from './use-rail-reads';
import { isUnread, railGroups, railTime, selectionState, sessionPreview, type RailSessionLike } from './rail-utils';

const now = new Date(2026, 11, 18, 20, 0, 0).getTime();

function session(patch: Partial<RailSessionLike>): RailSessionLike {
  return {
    id: 'a',
    title: '示例会话',
    updatedAt: now,
    pinned: 0,
    archived: 0,
    ...patch,
  };
}

describe('目录脊纯函数', () => {
  it('页码列时间按距离压成短格式，不再出现长日期', () => {
    expect(railTime(now - 30_000, now)).toBe('刚刚');
    expect(railTime(new Date(2026, 11, 18, 9, 5).getTime(), now)).toBe('09:05');
    expect(railTime(new Date(2026, 11, 17, 22, 0).getTime(), now)).toBe('昨天');
    expect(railTime(new Date(2026, 11, 15, 10, 0).getTime(), now)).toBe('周二');
    expect(railTime(new Date(2026, 11, 1, 10, 0).getTime(), now)).toBe('12-01');
    expect(railTime(new Date(2025, 10, 3, 10, 0).getTime(), now)).toBe('2025-11');
    expect(railTime(0, now)).toBe('');
  });

  it('三段分组保持顺序且归档不重复出现在最近里', () => {
    const rows = [
      session({ id: 'p1', pinned: 1 }),
      session({ id: 'n1' }),
      session({ id: 'a1', archived: 1 }),
      session({ id: 'p2', pinned: 1 }),
      session({ id: 'n2' }),
    ];
    const groups = railGroups(rows);
    expect(groups.pinned.map((item) => item.id)).toEqual(['p1', 'p2']);
    expect(groups.recent.map((item) => item.id)).toEqual(['n1', 'n2']);
    expect(groups.archived.map((item) => item.id)).toEqual(['a1']);
  });

  it('localStorage 已读标记脏 JSON（null/数组/非数字值）不会导致未读判断崩溃', () => {
    expect(parseRailReads('null')).toEqual({});
    expect(parseRailReads('[1,2]')).toEqual({});
    expect(parseRailReads('{bad json')).toEqual({});
    expect(parseRailReads('{"a":5,"b":"bad"}')).toEqual({ a: 5 });
    expect(() =>
      isUnread(session({ id: 'a', lastRole: 'assistant' }), { activeId: null, managing: false, reads: parseRailReads('null') }),
    ).not.toThrow();
  });

  it('未读只认对方刚说完且非当前会话', () => {
    const reads = { a: now - 60_000 };
    expect(isUnread(session({ id: 'a', lastRole: 'assistant' }), { activeId: null, managing: false, reads })).toBe(true);
    expect(isUnread(session({ id: 'a', lastRole: 'assistant' }), { activeId: 'a', managing: false, reads })).toBe(false);
    expect(isUnread(session({ id: 'a', lastRole: 'assistant' }), { activeId: null, managing: true, reads })).toBe(false);
    expect(isUnread(session({ id: 'b', lastRole: 'user' }), { activeId: null, managing: false, reads })).toBe(false);
    expect(isUnread(session({ id: 'b' }), { activeId: null, managing: false, reads: { b: now + 1 } })).toBe(false);
  });

  it('批选全选态区分全选、部分与空', () => {
    expect(selectionState([], [])).toBe('none');
    expect(selectionState(['a', 'b'], [])).toBe('none');
    expect(selectionState(['a', 'b'], ['a'])).toBe('some');
    expect(selectionState(['a', 'b'], ['a', 'b'])).toBe('all');
  });

  it('会话行第二行按输入中、末句、角色、模式、空白依次兜底', () => {
    expect(sessionPreview(session({}), true)).toBe('maharness正在输入…');
    expect(sessionPreview(session({ lastRole: 'user', lastMsg: '看下这个' }), false)).toContain('看下这个');
    expect(sessionPreview(session({ lastRole: 'assistant', lastMsg: '已经改好了' }), false)).toContain('maharness：');
    expect(sessionPreview(session({ role: '前端工程师' }), false)).toBe('前端工程师 接手了');
    expect(sessionPreview(session({ mode: 'plan' }), false)).toBe('计划模式');
    expect(sessionPreview(session({ mode: 'goal' }), false)).toBe('目标模式');
    expect(sessionPreview(session({}), false)).toBe('还没聊过，打个招呼吧');
  });
});
