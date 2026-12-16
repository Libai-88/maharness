import { ArrowRight } from 'lucide-react';
import { automationHint } from '../../workbench';
import type { WorkbenchAutomation } from '../../workbench-api';
import { Button } from '../ui/button';

interface Props {
  items: WorkbenchAutomation[];
  busy: string | null;
  onConfirm: (id: string, revision: number) => void;
  onAutomations: () => void;
}

function AutomationRow({ item, busy, onConfirm }: Pick<Props, 'busy' | 'onConfirm'> & { item: WorkbenchAutomation }) {
  return (
    <li className="flex items-start gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={item.name}>
          {item.name}
        </p>
        <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{automationHint(item)}</p>
      </div>
      <Button
        type="button"
        size="sm"
        className="h-7 px-3 text-xs"
        disabled={busy === item.id}
        onClick={() => onConfirm(item.id, item.revision)}
      >
        确认
      </Button>
    </li>
  );
}

export default function AutomationQueue({ items, busy, onConfirm, onAutomations }: Props) {
  if (!items.length) {
    return (
      <section
        data-testid="workbench-automations"
        className="flex items-center justify-between gap-3 border-t border-border/60 pt-4 text-sm text-muted-foreground"
      >
        <span>暂无需要确认的自动化</span>
        <button
          type="button"
          onClick={onAutomations}
          className="text-xs font-medium text-foreground/70 underline-offset-4 transition-colors duration-[var(--motion-fast)] hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          打开自动化
        </button>
      </section>
    );
  }
  return (
    <section
      data-testid="workbench-automations"
      className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)] md:px-5"
    >
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">等你点头</p>
          <p className="mt-1 text-xs text-muted-foreground">确认后才会按计划执行。</p>
        </div>
        <span className="rounded-full bg-state-attention px-2 py-0.5 text-[11px] font-medium text-foreground/80">
          待确认 {items.length}
        </span>
      </div>
      <ul className="mt-3 divide-y divide-border/60">
        {items.slice(0, 4).map((item) => (
          <AutomationRow key={item.id} item={item} busy={busy} onConfirm={onConfirm} />
        ))}
      </ul>
      <div className="mt-2 flex justify-end border-t border-border/50 pt-2">
        <Button type="button" variant="ghost" size="xs" onClick={onAutomations}>
          打开自动化
          <ArrowRight data-icon="inline-end" />
        </Button>
      </div>
    </section>
  );
}
