import { useEffect, useRef } from 'react';
import { dingOnce } from '../app-shell';

/** 切到后台时的新消息提醒：标题角标 + 一声轻响，回前台恢复。 */
export function useBackgroundNotice(streaming: boolean, messageCount: number) {
  const baseTitleRef = useRef(document.title);
  const notifiedRef = useRef(false);

  useEffect(() => {
    if (streaming && document.hidden && !notifiedRef.current) {
      document.title = `【新消息】${baseTitleRef.current}`;
      notifiedRef.current = true;
      dingOnce();
    }
  }, [streaming, messageCount]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (!document.hidden) {
        document.title = baseTitleRef.current;
        notifiedRef.current = false;
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);
}
