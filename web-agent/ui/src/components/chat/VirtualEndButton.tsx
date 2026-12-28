import { ArrowDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/** 虚拟长会话的「回到底部」按钮：与短会话 ThreadEndButton 同样的视觉与 data-testid。 */
export default function VirtualEndButton({
  streaming,
  active,
  onScrollToEnd,
}: {
  streaming: boolean;
  active: boolean;
  onScrollToEnd: () => void;
}) {
  const label = streaming ? '有新内容 · 回到运行中' : '回到底部';
  return (
    <button
      type="button"
      data-slot="message-scroller-button"
      data-testid="scroll-to-end"
      data-active={active ? 'true' : 'false'}
      tabIndex={active ? 0 : -1}
      onClick={onScrollToEnd}
      className={cn(
        'chat-scroll-end absolute bottom-4 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border/70 bg-card/95 px-3.5 py-1.5 text-xs text-foreground shadow-[0_14px_32px_-22px_rgb(30_28_24_/_0.45)] backdrop-blur-md',
        'transition-[translate,scale,opacity,background-color] duration-[var(--motion-base)] ease-[var(--ease-snappy)] hover:bg-muted',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        active ? 'translate-y-0 scale-100 opacity-100' : 'pointer-events-none translate-y-2 scale-95 opacity-0',
      )}
    >
      {streaming ? (
        <>
          <span className="size-1.5 rounded-full bg-state-success motion-safe:animate-pulse" aria-hidden="true" />
          <span>{label}</span>
        </>
      ) : (
        <>
          <ArrowDown className="size-3.5" aria-hidden="true" />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}
