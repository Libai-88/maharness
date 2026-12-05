import { AGENT_NAME } from '@/voice';
import { cn } from '@/lib/utils';

/**
 * 品牌字标：手写体只用于 maharness 本身，末尾一颗品牌色圆点作为收笔。
 * 其余标题继续用展示衬线，避免整页变成手账。
 */
export default function BrandWordmark({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label={AGENT_NAME.toLowerCase()}
      className={cn('inline-flex items-baseline whitespace-nowrap font-logo font-normal leading-none tracking-[-0.015em]', className)}
    >
      <span aria-hidden="true">{AGENT_NAME.toLowerCase()}</span>
      <span
        aria-hidden="true"
        className="ml-[0.06em] inline-block size-[0.105em] rounded-full bg-[linear-gradient(135deg,var(--brand-coral),var(--brand-gold)_42%,var(--brand-moss)_74%,var(--brand-slate))]"
      />
    </span>
  );
}
