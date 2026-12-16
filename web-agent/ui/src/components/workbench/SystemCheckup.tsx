import { ChevronRight } from 'lucide-react';
import type { WorkbenchSummary } from '../../workbench-api';
import { ExperienceFindingsPanel } from '../ExperienceFindingsPanel';

interface Props {
  summary: WorkbenchSummary;
  onSession: (id: string) => void;
  onChanged: () => Promise<void>;
}

export default function SystemCheckup({ summary, onSession, onChanged }: Props) {
  const { experience, metrics } = summary;
  const hasIssues = experience.openFindings > 0 || experience.undecidedFindings > 0;
  return (
    <details data-testid="system-checkup" className="group rounded-xl border border-border/70 bg-card/50 px-4 py-3">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 rounded-lg py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={`size-1.5 shrink-0 rounded-full ${hasIssues ? 'bg-state-warning' : 'bg-muted-foreground/40'}`}
            aria-hidden="true"
          />
          <span className="shrink-0 text-xs font-medium tracking-[0.08em] text-foreground/80">系统体检</span>
          <span className="truncate text-[11px] text-muted-foreground">
            体验复盘 {experience.reviewCount} 次 · 待分诊 {experience.undecidedFindings} · 开放问题 {experience.openFindings}
          </span>
        </span>
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground transition-transform duration-[var(--motion-fast)] group-open:rotate-90"
          aria-hidden="true"
        />
      </summary>
      <div className="mt-3 border-t border-border/60 pt-4">
        <ExperienceFindingsPanel experience={experience} metrics={metrics} onSession={onSession} onChanged={onChanged} />
      </div>
    </details>
  );
}
