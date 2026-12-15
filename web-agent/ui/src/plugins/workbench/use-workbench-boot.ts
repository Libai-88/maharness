import { useEffect, useRef } from 'react';
import type { WorkbenchStore } from './store';

/** 启动工作台：首次加载后若配置了连接但不可用，自动切到备份页。 */
export function useWorkbenchBoot(store: WorkbenchStore, onDetached: () => void) {
  const detach = useRef(onDetached);
  detach.current = onDetached;
  useEffect(() => {
    store.start().then(() => {
      const connection = store.getSnapshot().connection;
      if (connection.name && !connection.active) detach.current();
    });
  }, [store]);
}
