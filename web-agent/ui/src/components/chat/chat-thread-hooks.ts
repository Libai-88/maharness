import { useEffect, useMemo, useState } from 'react';
import { useFreshKeys } from '../../motion/useFreshKeys';
import type { ChatTimelineItem } from '../../chat/model';
import { materialApi, type MaterialCapabilities } from '../../material-api';

export function useMaterialCapabilities() {
  const [capabilities, setCapabilities] = useState<MaterialCapabilities | null>(null);
  useEffect(() => {
    let alive = true;
    void materialApi
      .capabilities()
      .then((value) => {
        if (alive) setCapabilities(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return capabilities;
}

export function noop() {}

export function useFreshTimeline(timeline: ChatTimelineItem[]) {
  const keys = useMemo(
    () =>
      timeline.flatMap((item) => {
        if (item.kind === 'marker') return [`marker:${item.id}`];
        return [...(item.user ? [`user:${item.user.id}`] : []), ...item.runs.map((run) => `run:${run.id}`)];
      }),
    [timeline],
  );
  // 只给本次新增且追加在末尾的消息一次入场；历史首屏、前插更早消息、流式 token 更新都不动。
  return useFreshKeys(keys, true);
}
