import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { materialApi } from '../../material-api';
import type { Material } from '../../material-api';
import { runsApi } from '../../run-api';
import RunFiles from '../../components/RunFiles';
import AttemptCard from './AttemptCard';
import { openSession, type Row } from './types';

function DetailMaterials({
  selected,
  names,
  onView,
}: {
  selected: Row;
  names: Record<string, string>;
  onView: (material: Material) => void;
}) {
  return (
    <div className="todo-detail-materials">
      <p className="todo-detail-label">关联资料</p>
      <div className="todo-detail-material-list">
        {selected.materials.map((ref) => (
          <Button
            key={ref.id}
            variant="outline"
            className="todo-material-btn"
            onClick={() =>
              void materialApi
                .get(ref.id)
                .then((material) => {
                  if (material.version !== ref.version) throw new Error('来源版本已变化，请重新关联');
                  onView(material);
                })
                .catch((e) => toast.error(String(e)))
            }
          >
            {names[ref.id] ?? '查看资料'}
          </Button>
        ))}
      </div>
    </div>
  );
}

function DetailLinks({ selected }: { selected: Row }) {
  if (!selected.sourceSessionId && !selected.executionSessionId) return null;
  return (
    <div className="todo-detail-links">
      {selected.sourceSessionId && (
        <Button variant="outline" className="todo-detail-link" onClick={() => openSession(selected.sourceSessionId ?? '')}>
          来源会话
        </Button>
      )}
      {selected.executionSessionId && (
        <Button variant="outline" className="todo-detail-link" onClick={() => openSession(selected.executionSessionId ?? '')}>
          执行会话
        </Button>
      )}
    </div>
  );
}

export default function ItemDetailDialog({
  selected,
  busy,
  names,
  mutate,
  execute,
  onView,
  onClose,
}: {
  selected?: Row;
  busy: boolean;
  names: Record<string, string>;
  mutate: (fn: () => Promise<unknown>) => Promise<boolean>;
  execute: (item: Row, newAttempt?: boolean) => Promise<void>;
  onView: (material: Material) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={!!selected} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="todo-hub todo-dialog todo-dialog--detail max-h-[90dvh] overflow-auto">
        <DialogHeader>
          <p className="todo-dialog-eyebrow" aria-hidden="true">
            事项折页
          </p>
          <DialogTitle>{selected?.title ?? '事项详情'}</DialogTitle>
        </DialogHeader>
        {selected && (
          <div className="todo-detail">
            {selected.note.trim() && <p className="todo-detail-note">{selected.note}</p>}
            <DetailLinks selected={selected} />
            {selected.materials.length > 0 && <DetailMaterials selected={selected} names={names} onView={onView} />}
            {selected.attempts.length > 0 && (
              <div className="todo-detail-attempts">
                <p className="todo-detail-label">执行回执</p>
                {selected.attempts.map((attempt) => (
                  <AttemptCard
                    key={attempt.runId}
                    attempt={attempt}
                    revision={selected.revision}
                    busy={busy}
                    onResume={() => void mutate(() => runsApi.resume(attempt.runId))}
                    onNewAttempt={() => void execute(selected, true)}
                    onCancel={() => void mutate(() => runsApi.cancel(attempt.runId))}
                  />
                ))}
              </div>
            )}
            {selected.executionSessionId && (
              <div className="todo-detail-files">
                <RunFiles sessionId={selected.executionSessionId} revision={selected.attempts[0]?.run?.updatedAt} onOpen={onView} />
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
