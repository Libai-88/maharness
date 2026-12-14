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
    <>
      {selected.materials.map((ref) => (
        <Button
          key={ref.id}
          variant="ghost"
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
    </>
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
      <DialogContent className="max-h-[90dvh] overflow-auto">
        <DialogHeader>
          <DialogTitle>{selected?.title ?? '事项详情'}</DialogTitle>
        </DialogHeader>
        {selected && (
          <>
            <p className="whitespace-pre-wrap">{selected.note}</p>
            <div className="flex flex-wrap gap-2">
              {selected.sourceSessionId && (
                <Button variant="outline" onClick={() => openSession(selected.sourceSessionId ?? '')}>
                  来源会话
                </Button>
              )}
              {selected.executionSessionId && (
                <Button variant="outline" onClick={() => openSession(selected.executionSessionId ?? '')}>
                  执行会话
                </Button>
              )}
            </div>
            <DetailMaterials selected={selected} names={names} onView={onView} />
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
            {selected.executionSessionId && (
              <RunFiles sessionId={selected.executionSessionId} revision={selected.attempts[0]?.run?.updatedAt} onOpen={onView} />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
