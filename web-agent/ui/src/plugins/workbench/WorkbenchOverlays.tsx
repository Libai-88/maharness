import type { WorkbenchState } from '../../../../plugins/workbench/model';
import type { Editor } from './shared';
import type { Preferences } from './Tasks';
import type { Clock } from './use-workbench-clock';
import type { WorkbenchUi } from './use-workbench-ui';
import { L } from './workbench-runtime';
import RecordEditor from './RecordEditor';
import { HelpDialog, PomoDialog, SearchDialog } from './WorkbenchDialogs';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface OverlayProps {
  ui: WorkbenchUi;
  data: WorkbenchState;
  edit: (editor: Editor) => void;
  clock: Clock | null;
  time: string;
  pomoTask: string;
  setPomoTask: (id: string) => void;
  prefs: Preferences;
  setPrefs: (patch: Partial<Preferences>) => void;
  startPomo: (id: string) => void;
  setClock: (clock: Clock | null) => void;
}

export function WorkbenchOverlays({
  ui,
  data,
  edit,
  clock,
  time,
  pomoTask,
  setPomoTask,
  prefs,
  setPrefs,
  startPomo,
  setClock,
}: OverlayProps) {
  return (
    <>
      {ui.editor && <RecordEditor key={`${ui.editor.kind}:${ui.editor.id || 'new'}`} editor={ui.editor} close={() => ui.setEditor(null)} />}
      <SearchDialog open={ui.search} onOpenChange={ui.setSearch} L={L} data={data} edit={edit} />
      <PomoDialog
        open={ui.pomoOpen}
        onOpenChange={ui.setPomoOpen}
        L={L}
        running={!!clock}
        breakTime={clock?.phase === 'break'}
        time={time}
        clockTask={clock?.task || ''}
        pomoTask={pomoTask}
        tasks={data.tasks}
        pomoMin={prefs.pomoMin}
        pomoBreak={prefs.pomoBreak}
        setPrefs={setPrefs}
        setPomoTask={setPomoTask}
        startPomo={startPomo}
        stop={() => setClock(null)}
      />
      <HelpDialog open={ui.help} onOpenChange={ui.setHelp} L={L} />
      <AlertDialog
        open={!!ui.confirmation}
        onOpenChange={(open) => {
          if (!open) ui.setConfirmation(null);
        }}
      >
        <AlertDialogContent className="wb-dialog wb-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{ui.confirmation?.title}</AlertDialogTitle>
            <AlertDialogDescription>{ui.confirmation?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{L('取消', 'Cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => ui.confirmation?.action()}>{L('确认', 'Confirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
