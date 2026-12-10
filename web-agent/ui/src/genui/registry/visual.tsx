import { cn } from 'cn';
import { Progress as UIProgress } from '@/components/ui/progress';
import { num, oneOf, records, text } from './props';
import type { GenUiComponent } from './types';

export const Chart: GenUiComponent = ({ props }) => {
  const data = records(props.data)
    .map((item) => ({ label: text(item.label ?? item.name), value: num(item.value), tone: text(item.tone) }))
    .filter((item) => item.label);
  const unit = text(props.unit);
  const explicitMax = num(props.max, 0);
  const max = explicitMax > 0 ? explicitMax : Math.max(1, ...data.map((item) => item.value));
  if (data.length === 0) return <div className="text-sm text-muted-foreground">暂无图表数据</div>;
  return (
    <div className="flex flex-col gap-2" role="img" aria-label="条形图">
      {data.map((item, index) => {
        const ratio = Math.max(0, Math.min(1, item.value / max));
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: Bars are stateless and labels may repeat.
          <div key={`${item.label}-${index}`} className="grid grid-cols-[minmax(4rem,7rem)_1fr_auto] items-center gap-2.5">
            <span className="truncate text-xs text-muted-foreground">{item.label}</span>
            <span className="h-2 overflow-hidden rounded-full bg-muted">
              <span
                className={cn('block h-full rounded-full', item.tone === 'muted' ? 'bg-foreground/25' : 'bg-[var(--brand-moss)]/80')}
                style={{ width: `${Math.max(2, ratio * 100)}%` }}
              />
            </span>
            <span className="text-right text-xs tabular-nums text-foreground/80">
              {item.value}
              {unit}
            </span>
          </div>
        );
      })}
    </div>
  );
};

export const Progress: GenUiComponent = ({ props }) => {
  const label = text(props.label);
  const value = num(props.value);
  const max = num(props.max, 100);
  const percent = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  const tone = oneOf(props.tone, ['default', 'good', 'warn'] as const, 'default');
  return (
    <div className="flex flex-col gap-1.5">
      {label ? (
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs text-muted-foreground">{label}</span>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {value}
            {max !== 100 ? ` / ${max}` : '%'}
          </span>
        </div>
      ) : null}
      <UIProgress
        value={percent}
        aria-label={label || '进度'}
        className={cn(
          'h-1.5',
          tone === 'good'
            ? '[&_[data-slot=progress-indicator]]:bg-[var(--brand-moss)]'
            : tone === 'warn'
              ? '[&_[data-slot=progress-indicator]]:bg-[var(--brand-gold)]'
              : undefined,
        )}
      />
    </div>
  );
};

export const Diff: GenUiComponent = ({ props }) => {
  const title = text(props.title);
  const lines = records(props.lines)
    .map((line) => ({ kind: oneOf(line.kind, ['add', 'del', 'context'] as const, 'context'), text: text(line.text) }))
    .filter((line) => line.text);
  if (lines.length === 0) return <div className="text-sm text-muted-foreground">暂无 diff</div>;
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-border/70 bg-muted/25">
      {title ? <div className="border-b border-border/60 px-3 py-2 font-mono text-[11px] text-muted-foreground">{title}</div> : null}
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[11.5px] leading-relaxed">
        <code>
          {lines.map((line, index) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: Diff position identifies otherwise identical lines.
              key={index}
              className={cn(
                'block whitespace-pre',
                line.kind === 'add' ? 'text-[var(--brand-moss)]' : line.kind === 'del' ? 'text-destructive' : 'text-muted-foreground',
              )}
            >
              {line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  '}
              {line.text}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
};

function safeMediaSrc(src: string): boolean {
  return /^(https?:\/\/|\/|data:image\/|#material=)/i.test(src.trim());
}

export const Media: GenUiComponent = ({ props }) => {
  const src = text(props.src);
  const alt = text(props.alt, '');
  const caption = text(props.caption);
  const kind = oneOf(props.kind, ['image', 'video'] as const, 'image');
  if (!src || !safeMediaSrc(src)) return <div className="text-sm text-muted-foreground">媒体地址不可用</div>;
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      {kind === 'video' ? (
        // biome-ignore lint/a11y/useMediaCaption: External media can carry embedded captions; the view contract has no track URL.
        <video src={src} controls className="w-full rounded-xl border border-border/60" />
      ) : (
        <img src={src} alt={alt} loading="lazy" className="max-h-80 w-full rounded-xl border border-border/60 object-contain" />
      )}
      {caption ? <figcaption className="text-[11px] leading-relaxed text-muted-foreground">{caption}</figcaption> : null}
    </figure>
  );
};
