import { useLayoutEffect, useRef } from 'react';

interface CommittedKeys {
  seen: Set<string>;
  last: string | undefined;
}

const EMPTY: ReadonlySet<string> = new Set();

/**
 * 找出「本次渲染新出现的键」，用于只给新消息、新轨迹步骤一次进场动画。
 *
 * - 首次渲染永远为空：历史会话/首屏数据不逐条瀑布；
 * - tailOnly 只认追加在末尾的新键：加载更早消息（前插）不演出；
 * - 被隐藏后重新显示的旧键已在 seen 里，不会再次触发；
 * - 已见键集只在提交后的 layout effect 里更新，渲染中断/重试不会把「新键」提前吃掉。
 */
export function useFreshKeys(keys: string[], tailOnly = false): ReadonlySet<string> {
  const committedRef = useRef<CommittedKeys | null>(null);
  const snapshot = committedRef.current;
  let fresh: ReadonlySet<string> = EMPTY;

  if (snapshot) {
    const next = new Set<string>();
    if (tailOnly) {
      const last = snapshot.last;
      const lastIndex = last === undefined ? -1 : keys.indexOf(last);
      if (lastIndex >= 0) {
        for (let i = lastIndex + 1; i < keys.length; i++) {
          if (!snapshot.seen.has(keys[i])) next.add(keys[i]);
        }
      } else if (last !== undefined) {
        // 末尾锚点被删（例如删掉最后一条消息）：只把真正没见过的新键当新消息。
        for (const key of keys) if (!snapshot.seen.has(key)) next.add(key);
      }
    } else {
      for (const key of keys) if (!snapshot.seen.has(key)) next.add(key);
    }
    if (next.size > 0) fresh = next;
  }

  useLayoutEffect(() => {
    if (!committedRef.current) {
      committedRef.current = { seen: new Set(keys), last: keys.at(-1) };
      return;
    }
    const committed = committedRef.current;
    for (const key of keys) committed.seen.add(key);
    committed.last = keys.at(-1);
  });

  return fresh;
}
