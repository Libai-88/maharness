import { useEffect } from 'react';
import type { WorkbenchStore } from './store';

interface ShortcutDeps {
  store: WorkbenchStore;
  viewIds: string[];
  setView: (view: string) => void;
  setSearch: (update: (open: boolean) => boolean) => void;
  setEditor: (editor: { kind: 'task' }) => void;
  setHelp: (open: boolean) => void;
}

/** 全局快捷键：⌘K 搜索、⌘Z 撤销、Alt+1–6 切页、N 新建任务、? 帮助。输入框和弹窗内不拦截。 */
export function useWorkbenchShortcuts({ store, viewIds, setView, setSearch, setEditor, setHelp }: ShortcutDeps) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const editable =
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName));
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearch((open) => !open);
        return;
      }
      if (editable || document.querySelector('[role=dialog],[role=alertdialog]')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        store.undo();
      } else if (event.altKey && /^[1-6]$/.test(event.key)) {
        event.preventDefault();
        setView(viewIds[Number(event.key) - 1]);
      } else if (!event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        setEditor({ kind: 'task' });
      } else if (event.key === '?') {
        event.preventDefault();
        setHelp(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [store, viewIds, setView, setSearch, setEditor, setHelp]);
}
