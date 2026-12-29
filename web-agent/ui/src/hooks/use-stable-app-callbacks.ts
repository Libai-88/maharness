import { useLayoutEffect, useMemo, useRef } from 'react';
import type { MaterialRef } from '../material-api';

interface StableAppCallbackSources {
  loadMoreSessions: () => unknown;
  selectSession: (id: string) => unknown;
  createSession: () => unknown;
  deleteSession: (id: string) => unknown;
  archiveSession: (id: string, archived: boolean) => unknown;
  pinSession: (id: string, pinned: boolean) => unknown;
  renameSession: (id: string, title: string) => unknown;
  batchDelete: (ids: string[]) => unknown;
  batchArchive: (ids: string[]) => unknown;
  onRunChanged: () => void;
  onQueueSupplement: (text: string) => Promise<unknown>;
  onSend: (text: string, materials?: MaterialRef[], requestKey?: string, images?: string[]) => void;
  onSelectModel: (id: string) => unknown;
}

/**
 * 应用级高频回调的稳定引用壳：useLayoutEffect 同步最新闭包到 ref，useMemo 只创建一次。
 * 流式期间 App 每次 rAF 重渲都不会再因内联箭头新建引用而击穿 Sidebar/ChatComposer 的 memo。
 */
export function useStableAppCallbacks(sources: StableAppCallbackSources) {
  const latest = useRef(sources);
  useLayoutEffect(() => {
    latest.current = sources;
  });

  return useMemo(
    () => ({
      onLoadMoreSessions: () => {
        void latest.current.loadMoreSessions();
      },
      onSelectSession: (id: string) => {
        void latest.current.selectSession(id);
      },
      onCreateSession: () => {
        void latest.current.createSession();
      },
      onDeleteSession: (id: string) => {
        void latest.current.deleteSession(id);
      },
      onArchiveSession: (id: string, archived: boolean) => {
        void latest.current.archiveSession(id, archived);
      },
      onPinSession: (id: string, pinned: boolean) => {
        void latest.current.pinSession(id, pinned);
      },
      onRenameSession: (id: string, title: string) => {
        void latest.current.renameSession(id, title);
      },
      onBatchDelete: (ids: string[]) => {
        void latest.current.batchDelete(ids);
      },
      onBatchArchive: (ids: string[]) => {
        void latest.current.batchArchive(ids);
      },
      onRunChanged: () => latest.current.onRunChanged(),
      onQueueSupplement: (text: string) => latest.current.onQueueSupplement(text),
      onSend: (text: string, materials?: MaterialRef[], requestKey?: string, images?: string[]) =>
        latest.current.onSend(text, materials, requestKey, images),
      onSelectModel: (id: string) => {
        void latest.current.onSelectModel(id);
      },
    }),
    [],
  );
}
