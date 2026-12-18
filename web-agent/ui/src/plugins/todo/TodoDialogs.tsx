import type { FormEvent } from 'react';
import { api } from '../../api';
import type { Material } from '../../material-api';
import ItemDetailDialog from './ItemDetailDialog';
import ItemEditDialog from './ItemEditDialog';
import { LegacyDialog, PreviewDialog } from './ItemDialogs';
import type { Row } from './types';
import type { LegacyCard } from './use-personal-items';

interface EditorState {
  editing?: Row;
  setEditing: (next: Row | undefined) => void;
  workspacePath: string;
  setWorkspacePath: (value: string) => void;
  save: (event: FormEvent) => void;
  attachFiles: (files: FileList | null) => Promise<void>;
  execute: (item: Row, newAttempt?: boolean) => Promise<void>;
}

interface TodoDialogsProps {
  editor: EditorState;
  projects: { id: string; name: string }[];
  names: Record<string, string>;
  busy: boolean;
  mutate: (fn: () => Promise<unknown>) => Promise<boolean>;
  selected?: Row;
  onView: (material: Material) => void;
  onCloseDetail: () => void;
  legacy?: LegacyCard[];
  setLegacy: (cards: LegacyCard[] | undefined) => void;
  viewing?: Material;
  setViewing: (material: Material | undefined) => void;
}

export default function TodoDialogs(props: TodoDialogsProps) {
  const { editor } = props;
  return (
    <>
      <ItemEditDialog
        editing={editor.editing}
        setEditing={(next) => editor.setEditing(next)}
        projects={props.projects}
        names={props.names}
        busy={props.busy}
        workspacePath={editor.workspacePath}
        setWorkspacePath={editor.setWorkspacePath}
        attachFiles={editor.attachFiles}
        mutate={props.mutate}
        save={editor.save}
        onClose={() => editor.setEditing(undefined)}
      />
      <ItemDetailDialog
        selected={props.selected}
        busy={props.busy}
        names={props.names}
        mutate={props.mutate}
        execute={editor.execute}
        onView={props.onView}
        onClose={props.onCloseDetail}
      />
      <LegacyDialog
        legacy={props.legacy}
        busy={props.busy}
        onClose={() => props.setLegacy(undefined)}
        onImport={(id) => void props.mutate(() => api(`/api/items/import-legacy/${encodeURIComponent(id)}`, { method: 'POST' }))}
      />
      <PreviewDialog viewing={props.viewing} onClose={() => props.setViewing(undefined)} />
    </>
  );
}
