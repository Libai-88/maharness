// ui/src/components/RunsView.tsx —— 运行记录页「运行检修台」：抬头、复盘席、运行流水与检视台
import { useState } from 'react';
import MaterialViewer from './MaterialViewer';
import type { Material } from '../material-api';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import RunFeed from './runs/RunFeed';
import RunInspectorDock from './runs/RunInspectorDock';
import RunLedgerHeader from './runs/RunLedgerHeader';
import ReviewSeat from './runs/ReviewSeat';
import RunsEmpty from './runs/RunsEmpty';
import { useReviewSelection, useRunInspection, useRunLedger } from './runs/useRunsView';
import './runs/runs-theme.css';

export default function RunsView({ onSession }: { onSession: (id: string) => void }) {
  const [viewing, setViewing] = useState<Material>();
  const { items, runs, error, refresh } = useRunLedger();
  const { reviewIds, reviewable, selectedReviewRuns, toggleReview } = useReviewSelection(runs);
  const { selected, inspect, close, dockRef } = useRunInspection();
  const topRuns = runs.filter((run) => !run.parentId);
  const inspected = selected ? (runs.find((run) => run.id === selected.id) ?? selected) : null;

  return (
    <ScrollArea className="runs-clear min-h-0 flex-1">
      <div className="runs-scroll">
        <RunLedgerHeader runs={runs} onRefresh={() => void refresh()} />
        {error && (
          <p role="alert" className="runs-error">
            {error}
          </p>
        )}
        {!runs.length && <RunsEmpty />}
        {reviewable.length > 0 && (
          <ReviewSeat reviewable={reviewable} selectedReviewRuns={selectedReviewRuns} reviewIds={reviewIds} onToggle={toggleReview} />
        )}
        {topRuns.length > 0 && (
          <div className="runs-board">
            <RunFeed
              runs={topRuns}
              items={items}
              selectedId={inspected?.id}
              onSession={onSession}
              onInspect={inspect}
              onOpen={setViewing}
              onRefresh={refresh}
            />
            <RunInspectorDock run={inspected} onClose={close} onInspect={inspect} dockRef={dockRef} />
          </div>
        )}
        <Dialog
          open={!!viewing}
          onOpenChange={(open) => {
            if (!open) setViewing(undefined);
          }}
        >
          <DialogContent className="flex h-[90dvh] max-w-5xl flex-col sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{viewing?.name}</DialogTitle>
            </DialogHeader>
            {viewing && <MaterialViewer material={viewing} />}
          </DialogContent>
        </Dialog>
      </div>
    </ScrollArea>
  );
}
