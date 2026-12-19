import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useFreshKeys } from './useFreshKeys';

describe('useFreshKeys', () => {
  it('首次渲染不演出，追加键只返回一次，流式重渲染不重复', () => {
    const { result, rerender } = renderHook(({ keys }) => useFreshKeys(keys), {
      initialProps: { keys: ['a', 'b'] },
    });
    expect(result.current.size).toBe(0);

    rerender({ keys: ['a', 'b', 'c'] });
    expect([...result.current]).toEqual(['c']);

    rerender({ keys: ['a', 'b', 'c'] });
    expect(result.current.size).toBe(0);

    rerender({ keys: ['a', 'b', 'c', 'd'] });
    expect([...result.current]).toEqual(['d']);
  });

  it('tailOnly 只认末尾追加，前插历史消息不演出', () => {
    const { result, rerender } = renderHook(({ keys }) => useFreshKeys(keys, true), {
      initialProps: { keys: ['user:1', 'run:1'] },
    });
    expect(result.current.size).toBe(0);

    rerender({ keys: ['user:0', 'user:1', 'run:1'] });
    expect(result.current.size).toBe(0);

    rerender({ keys: ['user:0', 'user:1', 'run:1', 'user:2', 'run:2'] });
    expect([...result.current]).toEqual(['user:2', 'run:2']);
  });

  it('末尾锚点被删除时，只把真正未见过的新键当作新内容', () => {
    const { result, rerender } = renderHook(({ keys }) => useFreshKeys(keys, true), {
      initialProps: { keys: ['a', 'b'] },
    });

    rerender({ keys: ['a', 'b-new', 'a-2'] });
    expect([...result.current]).toEqual(['b-new', 'a-2']);
  });
});
