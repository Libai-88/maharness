import { useId, useState, type FormEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { taskDefaults, uid, type Note, type Project, type Task } from '../../../../plugins/workbench/model';
import { useWorkbench, type Editor } from './shared';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { NoteFields, ProjectFields } from './RecordEditorMisc';
import { TaskFields } from './RecordEditorTask';

export default function RecordEditor({ editor, close }: { editor: Editor; close: () => void }) {
  const { data, store, L, remove } = useWorkbench(),
    prefix = useId();
  const source =
    editor.kind === 'task'
      ? data.tasks.find((x) => x.id === editor.id)
      : editor.kind === 'note'
        ? data.notes.find((x) => x.id === editor.id)
        : data.projects.find((x) => x.id === editor.id);
  const [task, setTask] = useState<Task>(() => taskDefaults(editor.kind === 'task' ? (source as Task) : {}));
  const [note, setNote] = useState<Note>(() =>
    editor.kind === 'note' && source
      ? ({ ...source } as Note)
      : { id: uid(), text: '', tags: [], createdAt: Date.now(), updatedAt: Date.now() },
  );
  const [project, setProject] = useState<Project>(() =>
    editor.kind === 'proj' && source
      ? ({ ...source } as Project)
      : { id: uid(), name: '', stage: '', next: '', blocker: '', status: 'active', updatedAt: Date.now() },
  );
  const [tags, setTags] = useState(() => (editor.kind === 'task' ? task.tags : note.tags).join(', '));
  const [attempted, setAttempted] = useState(false);
  const fieldId = (name: string) => prefix + '-' + name;
  const title = editor.kind === 'task' ? L('任务', 'Task') : editor.kind === 'note' ? L('灵感', 'Note') : L('项目', 'Project');
  const kindEn = editor.kind === 'task' ? 'TASK' : editor.kind === 'note' ? 'NOTE' : 'PROJECT';
  const valid = !!(editor.kind === 'task' ? task.title.trim() : editor.kind === 'note' ? note.text.trim() : project.name.trim());
  const save = (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (!valid) return;
    store.commit((draft) => {
      const parsedTags = [
        ...new Set(
          tags
            .split(/[,，#]/)
            .map((value) => value.trim())
            .filter(Boolean),
        ),
      ].slice(0, 12);
      const record =
        editor.kind === 'task'
          ? { ...task, title: task.title.trim(), tags: parsedTags }
          : editor.kind === 'note'
            ? { ...note, text: note.text.trim(), tags: parsedTags }
            : { ...project, name: project.name.trim() };
      record.updatedAt = Date.now();
      record._s = false;
      const items = (editor.kind === 'task' ? draft.tasks : editor.kind === 'note' ? draft.notes : draft.projects) as (
        | Task
        | Note
        | Project
      )[];
      const index = items.findIndex((item) => item.id === record.id);
      if (index < 0) items.unshift(record);
      else items[index] = record;
      if (!editor.id) draft.meta.sample = false;
    });
    close();
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent className="wb-dialog wb-editor gap-0 sm:max-w-lg" data-testid="workbench-editor" data-kind={editor.kind}>
        <SheetHeader>
          <p className="wb-editor-kicker" aria-hidden>
            {editor.id ? L('改写记录', 'EDIT RECORD') : L('新建记录', 'NEW RECORD')} · {kindEn}
          </p>
          <SheetTitle>
            {editor.id ? L('编辑', 'Edit') : L('新建', 'New')} {title}
          </SheetTitle>
          <SheetDescription>{L('保存到应用工作台。', 'Save to application storage.')}</SheetDescription>
        </SheetHeader>
        <form onSubmit={save} className="wb-editor-form">
          <div className="wb-editor-scroll">
            {editor.kind === 'task' && (
              <TaskFields
                L={L}
                fieldId={fieldId}
                data={data}
                task={task}
                setTask={setTask}
                attempted={attempted}
                valid={valid}
                tags={tags}
                setTags={setTags}
              />
            )}
            {editor.kind === 'note' && (
              <NoteFields
                L={L}
                fieldId={fieldId}
                attempted={attempted}
                valid={valid}
                note={note}
                setNote={setNote}
                tags={tags}
                setTags={setTags}
              />
            )}
            {editor.kind === 'proj' && <ProjectFields L={L} fieldId={fieldId} project={project} setProject={setProject} />}
          </div>
          <SheetFooter className="wb-editor-foot">
            {editor.id && (
              <Button type="button" variant="outline" onClick={() => deleteRecord(editor, remove, close)}>
                <Trash2 data-icon="inline-start" aria-hidden />
                {L('删除', 'Delete')}
              </Button>
            )}
            <Button type="submit">{L('保存', 'Save')}</Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
/** 删除当前记录并关闭编辑器；无 id（新建）时只关闭。 */
function deleteRecord(editor: Editor, remove: (kind: Editor['kind'], ids: string[]) => void, close: () => void) {
  if (editor.id) remove(editor.kind, [editor.id]);
  close();
}
