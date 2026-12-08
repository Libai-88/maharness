import { AGENT_NAME } from '@/voice';
import { cn } from '@/lib/utils';
import { WORDMARK_PATHS, WORDMARK_TRANSFORM, WORDMARK_VIEWBOX } from './wordmarkPaths';

/**
 * 品牌字标：9 个字母已经转成矢量路径，不再依赖手写字体。
 * 整体压窄、抬高并前倾，m/h 略加配重；收笔交给最后一个 s 自己的回锋，不再额外加句点。
 */
export default function BrandWordmark({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label={AGENT_NAME.toLowerCase()}
      className={cn('inline-flex items-center whitespace-nowrap leading-none', className)}
    >
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox={WORDMARK_VIEWBOX}
        fill="currentColor"
        className="block h-[1em] w-auto overflow-visible"
      >
        <g transform={WORDMARK_TRANSFORM}>
          {WORDMARK_PATHS.map(({ d, weighted }) => (
            <path
              key={d.slice(0, 32)}
              d={d}
              {...(weighted
                ? {
                    stroke: 'currentColor',
                    strokeWidth: 6,
                    strokeLinejoin: 'round',
                    style: { paintOrder: 'stroke fill' },
                  }
                : {})}
            />
          ))}
        </g>
      </svg>
    </span>
  );
}
