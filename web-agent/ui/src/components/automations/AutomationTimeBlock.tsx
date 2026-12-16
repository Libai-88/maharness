import type { AutomationTrigger } from '../../automation-api';
import { triggerTimeBlock } from '../../automation-view';

export default function AutomationTimeBlock({ trigger }: { trigger: AutomationTrigger }) {
  const block = triggerTimeBlock(trigger);
  return (
    <div className="min-w-0 w-full border-r border-border/60 pr-2 sm:pr-3" title={block.title}>
      <p className="text-[10px] font-medium tracking-[0.16em] text-muted-foreground">{block.badge}</p>
      <p className="mt-1 truncate font-mono text-lg leading-tight font-medium tabular-nums text-foreground/90 sm:text-xl">
        {block.primary}
      </p>
      <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={block.secondary}>
        {block.secondary}
      </p>
    </div>
  );
}
