import { useLayoutEffect, useMemo, useRef } from 'react';
import RunControls from './RunControls';
import RunDetails from './RunDetails';
import type { RunInfo } from '../run-api';
import type { Material } from '../material-api';

interface RunSlotInputs {
  run: RunInfo | null;
  sessionId?: string;
  onChanged: () => void;
  onResume: () => void;
  onNewTask: (message: string) => Promise<void>;
  onOpenMaterial: (next: { material: Material; quote?: string } | undefined) => void;
  onUseMaterial: (material: Material, quote?: string) => void;
}

/** 把传给 ChatView / ChatComposer 的 runControls、runDetails JSX 按引用稳定化，避免击穿下游 memo。 */
export function useRunSlots({ run, sessionId, ...callbacks }: RunSlotInputs) {
  const latest = useRef(callbacks);
  useLayoutEffect(() => {
    latest.current = callbacks;
  });

  const runControls = useMemo(
    () =>
      run ? (
        <RunControls
          key={run.id}
          run={run}
          onChanged={() => latest.current.onChanged()}
          onResume={async () => {
            await latest.current.onResume();
          }}
          onNew={(message) => latest.current.onNewTask(message)}
        />
      ) : null,
    [run],
  );

  const runDetails = useMemo(
    () =>
      run ? (
        <RunDetails
          run={run}
          sessionId={sessionId}
          onOpen={(material) => latest.current.onOpenMaterial({ material })}
          onUse={(material) => latest.current.onUseMaterial(material)}
        />
      ) : undefined,
    [run, sessionId],
  );

  return { runControls, runDetails };
}
