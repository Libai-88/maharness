import type { Automation, AutomationOccurrence } from '../../automation-api';
import type { AutomationTemplate } from '../../automation-form';
import AutomationEmpty from './AutomationEmpty';
import AutomationRow from './AutomationRow';

interface Props {
  automations: Automation[];
  occurrences: Map<string, AutomationOccurrence[]>;
  editingId: string | null;
  busy: string | null;
  onPickTemplate: (template: AutomationTemplate) => void;
  onConfirm: (item: Automation) => void;
  onRun: (item: Automation) => void;
  onPause: (item: Automation) => void;
  onResume: (item: Automation) => void;
  onEdit: (item: Automation) => void;
  onCancel: (item: Automation) => void;
  onOpenSession: (id: string) => void;
  onStopRun: (item: Automation, occurrence: AutomationOccurrence) => void;
}

export default function AutomationSchedule(props: Props) {
  const { automations, occurrences, editingId, busy, onOpenSession, onStopRun } = props;
  return (
    <section aria-labelledby="automation-schedule-title" className="min-w-0">
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <h2 id="automation-schedule-title" className="text-sm font-medium tracking-[0.08em] text-foreground/80">
            值守时刻表
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">待确认优先，已启用按下一班排。</p>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">共 {automations.length} 项</span>
      </div>
      {automations.length === 0 ? (
        <AutomationEmpty onPickTemplate={props.onPickTemplate} />
      ) : (
        <div
          data-testid="automation-schedule"
          className="overflow-hidden rounded-2xl border border-border/70 bg-card shadow-[var(--shadow-2xs)]"
        >
          <ul>
            {automations.map((item) => (
              <AutomationRow
                key={item.id}
                item={item}
                history={occurrences.get(item.id) ?? []}
                editing={editingId === item.id}
                busy={busy}
                onConfirm={() => props.onConfirm(item)}
                onRun={() => props.onRun(item)}
                onPause={() => props.onPause(item)}
                onResume={() => props.onResume(item)}
                onEdit={() => props.onEdit(item)}
                onCancel={() => props.onCancel(item)}
                onOpenSession={onOpenSession}
                onStopRun={(occurrence) => onStopRun(item, occurrence)}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
