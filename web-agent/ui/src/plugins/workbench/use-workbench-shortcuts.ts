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

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

function runCommand(event: KeyboardEvent, deps: ShortcutDeps) {
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && key === 'z') {
    event.preventDefault();
    deps.store.undo();
    return;
  }
  if (event.altKey && /^[1-6]$/.test(event.key)) {
    event.preventDefault();
    deps.setView(deps.viewIds[Number(event.key) - 1]);
    return;
  }
  if (!event.ctrlKey && !event.metaKey && key === 'n') {
    event.preventDefault();
    deps.setEditor({ kind: 'task' });
    return;
  }
  if (event.key === '?') {
    event.preventDefault();
    deps.setHelp(true);
  }
}

/** 全局快捷键：⌘K 搜索、⌘Z 撤销、Alt+1–6 切页、N 新建任务、? 帮助。输入框和弹窗内不拦截。 */
export function useWorkbenchShortcuts(deps: ShortcutDeps) {
  const { setSearch } = deps;
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearch((open) => !open);
        return;
      }
      if (isEditable(event.target) || document.querySelector('[role=dialog],[role=alertdialog]')) return;
      runCommand(event, deps);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [deps, setSearch]);
}
