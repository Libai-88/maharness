import { toast } from 'sonner';
import { removeRecords, type Kind } from '../../../../plugins/workbench/model';
import type { Editor } from './shared';
import type { WorkbenchStore } from './store';

interface ActionDeps {
  store: WorkbenchStore;
  L: (zh: string, en: string) => string;
  setSearch: (open: boolean) => void;
  setEditor: (editor: Editor | null) => void;
  setPomoOpen: (open: boolean) => void;
  startFocus: (id: string) => void;
}

/** 工作台跨视图动作：打开编辑器、删除（可撤销）、从任务启动番茄钟。 */
export function useWorkbenchActions({ store, L, setSearch, setEditor, setPomoOpen, startFocus }: ActionDeps) {
  const edit = (next: Editor) => {
    setSearch(false);
    setEditor(next);
  };
  const remove = (kind: Kind, ids: string[]) => {
    store.commit((draft) => removeRecords(draft, kind, ids));
    toast.success(L('已移至回收站', 'Moved to recycle bin'), {
      action: { label: L('撤销', 'Undo'), onClick: () => store.undo() },
    });
  };
  const startPomo = (id: string) => {
    startFocus(id);
    setPomoOpen(true);
  };
  return { edit, remove, startPomo };
}
