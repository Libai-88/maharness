import type { Material } from '../material-api';
import type { RunInfo } from '../run-api';
import { Button } from '@/components/ui/button';
import RunFiles from './RunFiles';
import './run-sheet/run-sheet-theme.css';

export default function RunDetails({
  run,
  sessionId,
  onOpen,
  onUse,
}: {
  run: RunInfo;
  sessionId?: string;
  onOpen: (material: Material) => void;
  onUse: (material: Material) => void;
}) {
  return (
    <div className="rd-sheet rd-details flex min-w-0 flex-col gap-2">
      <RunFiles sessionId={sessionId} revision={run.updatedAt} onOpen={onOpen} onUse={onUse} />
      {run.materials?.length ? (
        <div className="flex flex-wrap gap-2 px-4 py-2">
          {run.materials.map((material) => (
            <Button key={material.id} variant="ghost" size="sm" onClick={() => onOpen(material)}>
              {material.name}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
