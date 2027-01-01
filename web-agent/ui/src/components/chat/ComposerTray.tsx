import type { ChatComposerController } from '../../hooks/useChatComposer';
import { Suspense, lazy, useEffect, useId, useState, type ReactNode } from 'react';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { ChevronDown as IconChevronDown } from 'lucide-react';
import { collapse, rise } from '../../motion/tokens';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';

const PendingInferenceCard = lazy(() => import('./PendingInferenceCard'));

interface Props {
  top?: ReactNode;
  blocking?: ReactNode;
  details?: ReactNode;
  sessionKey?: string;
  streaming: boolean;
  composer: ChatComposerController;
  pendingInference?: { objective: string; rationale: string; confidence: number } | null;
  onConfirmInference?: (objective: string, acceptance: string) => void;
}

function TaskDetailsSection({ id, details }: { id: string; details: ReactNode }) {
  return (
    <div
      id={id}
      data-testid="task-details"
      className="chat-task-details mt-1.5 flex max-h-[min(8dvh,10rem)] min-w-0 flex-col gap-2 overflow-y-auto overscroll-contain pr-1"
    >
      {details}
    </div>
  );
}

function TaskDetailsToggle({ id, details, sessionKey }: { id: string; details: ReactNode; sessionKey?: string }) {
  const [open, setOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换会话时收起上一会话的任务详情
  useEffect(() => setOpen(false), [sessionKey]);
  return (
    <div className="min-w-0">
      <button
        type="button"
        data-testid="task-details-toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
        className="chat-details-toggle inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-muted-foreground transition-colors duration-150 hover:bg-muted/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <IconChevronDown className={cn('size-3 transition-transform duration-150', open && 'rotate-180')} aria-hidden="true" />
        任务详情
      </button>
      {reduceMotion ? (
        open && <TaskDetailsSection id={id} details={details} />
      ) : (
        <AnimatePresence initial={false}>
          {open && (
            <m.div
              key="task-details"
              data-motion="task-details"
              variants={collapse}
              initial="hidden"
              animate="visible"
              exit="exit"
              style={{ overflow: 'hidden' }}
            >
              <TaskDetailsSection id={id} details={details} />
            </m.div>
          )}
        </AnimatePresence>
      )}
    </div>
  );
}

export default function ComposerTray({
  top,
  blocking,
  details,
  sessionKey,
  streaming,
  composer,
  pendingInference,
  onConfirmInference,
}: Props) {
  const detailsId = useId();
  const hasBlocking = Boolean(pendingInference || blocking);
  return (
    <>
      {top && (
        <div data-testid="task-top" className="chat-task-top flex min-w-0 flex-col gap-2">
          {top}
        </div>
      )}
      {hasBlocking && (
        <ScrollArea
          data-testid="chat-context"
          role="region"
          aria-label="任务状态与审批"
          className="max-h-[min(11dvh,10rem)] [&_[data-slot=scroll-area-viewport]]:max-h-[min(11dvh,10rem)] [&_[data-slot=scroll-area-viewport]]:overscroll-contain"
        >
          <div className="flex min-w-0 flex-col gap-2 pr-3">
            <AnimatePresence initial={false}>
              {pendingInference && (
                <m.div
                  key={pendingInference.objective}
                  data-motion="task-card"
                  className="min-w-0"
                  variants={rise}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                >
                  <Suspense fallback={null}>
                    <PendingInferenceCard
                      pendingInference={pendingInference}
                      composer={composer}
                      streaming={streaming}
                      onConfirmInference={onConfirmInference}
                    />
                  </Suspense>
                </m.div>
              )}
            </AnimatePresence>
            {blocking}
          </div>
        </ScrollArea>
      )}
      {details && <TaskDetailsToggle id={detailsId} details={details} sessionKey={sessionKey} />}
    </>
  );
}
