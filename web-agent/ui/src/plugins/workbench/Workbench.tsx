import { useSyncExternalStore } from 'react';
import { WorkbenchContext } from './shared';
import { L, english, navigation, pageOf, store } from './workbench-runtime';
import { useWorkbenchPrefs } from './use-workbench-prefs';
import { useWorkbenchClock } from './use-workbench-clock';
import { useWorkbenchActions } from './use-workbench-actions';
import { useWorkbenchBoot } from './use-workbench-boot';
import { useWorkbenchShortcuts } from './use-workbench-shortcuts';
import { makeConfirm, useWorkbenchUi } from './use-workbench-ui';
import { WorkbenchChrome } from './WorkbenchChrome';
import { WorkbenchOverlays } from './WorkbenchOverlays';

export default function Workbench() {
  const { data: storedData, connection } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const data = { ...storedData, tasks: storedData.tasks.filter((task) => task.lifecycle !== 'archived') };
  const { prefs, setPrefs } = useWorkbenchPrefs();
  const ui = useWorkbenchUi();
  const pomo = useWorkbenchClock({ store, prefs, L });
  const { edit, remove, startPomo } = useWorkbenchActions({
    store,
    L,
    setSearch: ui.setSearch,
    setEditor: ui.setEditor,
    setPomoOpen: ui.setPomoOpen,
    startFocus: pomo.startPomo,
  });
  useWorkbenchBoot(store, () => ui.setView('backup'));
  useWorkbenchShortcuts({
    store,
    viewIds: navigation.map((item) => item.id),
    setView: ui.setView,
    setSearch: ui.setSearch,
    setEditor: ui.setEditor,
    setHelp: ui.setHelp,
  });
  const page = pageOf(ui.view);
  const context = { data, store, L, english, edit, remove, startPomo, confirm: makeConfirm(ui.setConfirmation, L) };
  return (
    <div className="wb-hub wb-app">
      <WorkbenchContext.Provider value={context}>
        <WorkbenchChrome
          ui={ui}
          page={page}
          data={data}
          error={connection.error}
          prefs={prefs}
          setPrefs={setPrefs}
          clock={pomo.clock}
          time={pomo.time}
        />
        <WorkbenchOverlays
          ui={ui}
          data={data}
          edit={edit}
          clock={pomo.clock}
          time={pomo.time}
          pomoTask={pomo.pomoTask}
          setPomoTask={pomo.setPomoTask}
          prefs={prefs}
          setPrefs={setPrefs}
          startPomo={startPomo}
          setClock={pomo.setClock}
        />
      </WorkbenchContext.Provider>
    </div>
  );
}
