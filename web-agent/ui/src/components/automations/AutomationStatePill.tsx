import { CalendarClock, Clock3, FileClock, Link2, Play } from 'lucide-react';
import type { Automation, AutomationTrigger } from '../../automation-api';
import { automationStateView } from '../../automation-view';

type StateTone = ReturnType<typeof automationStateView>['tone'];

const TONE_CLASSES: Record<StateTone, string> = {
  pending: 'border border-state-warning/35 bg-state-attention text-foreground/85',
  active: 'border border-state-success/25 bg-muted text-foreground/85',
  paused: 'bg-muted text-foreground/75',
  danger: 'bg-destructive/10 text-destructive',
  muted: 'bg-muted/70 text-muted-foreground',
};

const DOT_CLASSES: Record<StateTone, string> = {
  pending: 'border border-state-warning bg-transparent',
  active: 'bg-state-success',
  paused: 'border border-muted-foreground/70 bg-transparent',
  danger: 'bg-destructive',
  muted: 'bg-muted-foreground/50',
};

export default function AutomationStatePill({ item }: { item: Pick<Automation, 'state' | 'approval'> }) {
  const view = automationStateView(item);
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${TONE_CLASSES[view.tone]}`}
    >
      <span className={`size-1.5 shrink-0 rounded-full ${DOT_CLASSES[view.tone]}`} aria-hidden="true" />
      {view.label}
    </span>
  );
}

export function TriggerGlyph({ trigger }: { trigger: AutomationTrigger }) {
  if (trigger.type === 'url') return <Link2 className="size-3.5 shrink-0" aria-hidden="true" />;
  if (trigger.type === 'file') return <FileClock className="size-3.5 shrink-0" aria-hidden="true" />;
  if (trigger.type === 'manual') return <Play className="size-3.5 shrink-0" aria-hidden="true" />;
  if (trigger.type === 'once') return <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />;
  return <Clock3 className="size-3.5 shrink-0" aria-hidden="true" />;
}
