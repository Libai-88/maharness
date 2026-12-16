import { CalendarClock, ChevronRight } from 'lucide-react';
import { AUTOMATION_TEMPLATES, type AutomationTemplate } from '../../automation-form';

export default function AutomationEmpty({ onPickTemplate }: { onPickTemplate: (template: AutomationTemplate) => void }) {
  return (
    <div data-testid="automation-empty" className="rounded-2xl border border-dashed border-border bg-card/45 p-5 sm:p-7">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
          <CalendarClock className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-base font-medium tracking-[-0.01em]">时刻表还是空白</p>
          <p className="mt-1 text-sm text-muted-foreground">先挑一张值守单模板，或者在起草台写下第一件事。</p>
        </div>
      </div>
      <div className="mt-4 grid gap-2">
        {AUTOMATION_TEMPLATES.map((template) => (
          <button
            key={template.id}
            type="button"
            onClick={() => onPickTemplate(template)}
            className="group flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-card px-3.5 py-3 text-left transition-[border-color,background-color] duration-[var(--motion-fast)] hover:border-foreground/20 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{template.title}</span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">{template.hint}</span>
            </span>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground transition-transform duration-[var(--motion-fast)] group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </button>
        ))}
      </div>
    </div>
  );
}
