import { useId } from 'react';
import { cn } from '@/lib/utils';

/**
 * 品牌笔触：一条连续的陶土—苔绿墨线，取自小羊的卷角。
 * 只做识别与呼吸感，不承载信息；动效只在欢迎页播一次。
 */
export default function BrandStroke({ size = 24, className }: { size?: number; className?: string }) {
  const rawId = useId();
  const gradientId = `brand-stroke-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={cn('shrink-0 select-none overflow-visible', className)}
    >
      <defs>
        <linearGradient id={gradientId} x1="8" y1="46" x2="56" y2="16" gradientUnits="userSpaceOnUse">
          <stop stopColor="var(--brand-coral)" />
          <stop offset="0.38" stopColor="var(--brand-gold)" />
          <stop offset="0.72" stopColor="var(--brand-moss)" />
          <stop offset="1" stopColor="var(--brand-slate)" />
        </linearGradient>
      </defs>
      <path
        d="M46 12C29 7 12 17 12 32c0 16 17 24 31 16 12-7 11-24-2-27-10-2-18 6-15 14 3 7 12 7 15 1"
        pathLength={1}
        stroke={`url(#${gradientId})`}
        strokeWidth="5.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="41" cy="35" r="2.8" fill="var(--brand-gold)" />
    </svg>
  );
}
