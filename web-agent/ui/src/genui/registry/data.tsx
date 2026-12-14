import { useMemo, useState } from 'react';
import { cn } from 'cn';
import { Badge as UIBadge } from '@/components/ui/badge';
import { bool, num, oneOf, records, text } from './props';
import { isRecord } from '../spec-values';
import type { GenUiComponent } from './types';

export const Text: GenUiComponent = ({ props, children }) => {
  const content = text(props.content);
  const variant = oneOf(props.variant, ['body', 'heading', 'caption', 'mono'] as const, 'body');
  const tone = oneOf(props.tone, ['default', 'muted', 'success', 'danger'] as const, 'default');
  const variantClass =
    variant === 'heading'
      ? 'text-base font-medium leading-snug text-foreground'
      : variant === 'caption'
        ? 'text-xs leading-relaxed text-muted-foreground'
        : variant === 'mono'
          ? 'font-mono text-xs leading-relaxed text-foreground/90'
          : 'text-sm leading-relaxed text-foreground/90';
  const toneClass =
    tone === 'muted'
      ? 'text-muted-foreground'
      : tone === 'success'
        ? 'text-[var(--brand-moss)]'
        : tone === 'danger'
          ? 'text-destructive'
          : undefined;
  return <div className={cn('min-w-0 whitespace-pre-wrap break-words', variantClass, toneClass)}>{content || children}</div>;
};

interface ListRow {
  title: string;
  detail: string;
  done: boolean;
}

function listRows(items: unknown): ListRow[] {
  const raw = Array.isArray(items) ? items : [];
  return raw
    .map((item) => {
      if (typeof item === 'string' || typeof item === 'number') return { title: String(item), detail: '', done: false };
      if (!isRecord(item)) return null;
      return {
        title: text(item.title ?? item.label),
        detail: text(item.detail ?? item.note),
        done: bool(item.done ?? item.completed),
      };
    })
    .filter((item): item is ListRow => Boolean(item?.title));
}

export const List: GenUiComponent = ({ props }) => {
  const rows = listRows(props.items);
  const ordered = bool(props.ordered);
  const checkable = bool(props.checkable);
  const filterable = bool(props.filterable);
  const [query, setQuery] = useState('');
  const [checked, setChecked] = useState<Record<number, boolean>>({});
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (!needle) return rows.map((row, index) => ({ row, index }));
    return rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => `${row.title} ${row.detail}`.toLocaleLowerCase().includes(needle));
  }, [query, rows]);
  if (rows.length === 0) return <div className="text-sm text-muted-foreground">暂无条目</div>;
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {filterable ? (
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="筛选条目"
          placeholder="筛选条目…"
          className="h-8 w-full rounded-lg border border-border/70 bg-background/60 px-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-[var(--brand-moss)]/60 focus-visible:ring-2 focus-visible:ring-[var(--brand-moss)]/15"
        />
      ) : null}
      {visible.length === 0 ? <div className="text-sm text-muted-foreground">没有匹配的条目</div> : null}
      <Tag className="flex flex-col gap-2">
        {visible.map(({ row, index }) => {
          const isChecked = checked[index] ?? row.done;
          return (
            <li key={`${row.title}-${index}`} className="flex min-w-0 items-start gap-2.5 rounded-lg bg-muted/35 px-3 py-2">
              {checkable ? (
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={(event) => setChecked((current) => ({ ...current, [index]: event.target.checked }))}
                  aria-label={row.title}
                  className="mt-0.5 size-3.5 shrink-0 accent-[var(--brand-moss)]"
                />
              ) : (
                <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[var(--brand-moss)]/65" aria-hidden="true" />
              )}
              <span className="min-w-0">
                <span className={cn('block text-sm leading-snug text-foreground/90', isChecked && 'text-muted-foreground line-through')}>
                  {row.title}
                </span>
                {row.detail ? <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{row.detail}</span> : null}
              </span>
            </li>
          );
        })}
      </Tag>
    </div>
  );
};

export const KeyValue: GenUiComponent = ({ props }) => {
  const items = records(props.items)
    .map((item) => ({ key: text(item.key ?? item.label), value: text(item.value ?? item.detail) }))
    .filter((item) => item.key);
  const columns = Math.max(1, Math.min(3, Math.round(num(props.columns, 2))));
  if (items.length === 0) return <div className="text-sm text-muted-foreground">暂无字段</div>;
  return (
    <dl
      className={cn(
        'grid gap-x-5 gap-y-2',
        columns === 1 ? 'grid-cols-1' : columns === 2 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
      )}
    >
      {items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: Repeated labels are valid in this stateless list.
        <div key={`${item.key}-${index}`} className="flex min-w-0 flex-col gap-0.5 border-b border-border/50 pb-1.5">
          <dt className="text-[11px] tracking-wide text-muted-foreground">{item.key}</dt>
          <dd className="truncate text-sm text-foreground/90">{item.value || '—'}</dd>
        </div>
      ))}
    </dl>
  );
};

export const Metric: GenUiComponent = ({ props }) => {
  const label = text(props.label, '指标');
  const value = text(props.value, '—');
  const unit = text(props.unit);
  const change = text(props.change);
  const tone = oneOf(props.tone, ['default', 'good', 'warn', 'bad'] as const, 'default');
  const valueTone =
    tone === 'good'
      ? 'text-[var(--brand-moss)]'
      : tone === 'warn'
        ? 'text-[var(--brand-gold)]'
        : tone === 'bad'
          ? 'text-destructive'
          : 'text-foreground';
  return (
    <div className="min-w-0 rounded-xl bg-muted/40 px-3.5 py-3">
      <div className="truncate text-[11px] tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className={cn('text-xl leading-none font-medium tabular-nums', valueTone)}>{value}</span>
        {unit ? <span className="text-[11px] text-muted-foreground">{unit}</span> : null}
      </div>
      {change ? <div className="mt-1.5 text-[11px] text-muted-foreground">{change}</div> : null}
    </div>
  );
};

export const Badge: GenUiComponent = ({ props }) => {
  const label = text(props.label);
  const tone = oneOf(props.tone, ['neutral', 'success', 'warn', 'danger'] as const, 'neutral');
  if (!label) return null;
  const className =
    tone === 'success'
      ? 'border-[color-mix(in_oklab,var(--brand-moss)_35%,var(--border))] text-[var(--brand-moss)]'
      : tone === 'warn'
        ? 'border-[color-mix(in_oklab,var(--brand-gold)_38%,var(--border))] text-[var(--brand-gold)]'
        : tone === 'danger'
          ? 'border-destructive/30 text-destructive'
          : undefined;
  return (
    <UIBadge variant={tone === 'danger' ? 'destructive' : 'outline'} className={className}>
      {label}
    </UIBadge>
  );
};

interface TimelineItem {
  time: string;
  title: string;
  detail: string;
  status: 'done' | 'active' | 'pending' | 'failed';
}

export const Timeline: GenUiComponent = ({ props }) => {
  const items: TimelineItem[] = records(props.items)
    .map((item) => ({
      time: text(item.time),
      title: text(item.title),
      detail: text(item.detail),
      status: oneOf(item.status, ['done', 'active', 'pending', 'failed'] as const, 'pending'),
    }))
    .filter((item) => item.title);
  if (items.length === 0) return <div className="text-sm text-muted-foreground">暂无时间线</div>;
  return (
    <ol className="flex flex-col">
      {items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: Timeline positions distinguish events with identical titles.
        <li key={`${item.title}-${index}`} className="relative flex gap-3 pb-4 last:pb-0">
          {index < items.length - 1 ? <span className="absolute top-4 bottom-0 left-[5px] w-px bg-border" aria-hidden="true" /> : null}
          <span
            className={cn(
              'relative mt-1 size-[11px] shrink-0 rounded-full border-2 border-card',
              item.status === 'done'
                ? 'bg-[var(--brand-moss)]'
                : item.status === 'active'
                  ? 'bg-[var(--brand-gold)]'
                  : item.status === 'failed'
                    ? 'bg-destructive'
                    : 'bg-border',
            )}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-sm leading-snug text-foreground/90">{item.title}</span>
              {item.time ? <span className="text-[11px] tabular-nums text-muted-foreground">{item.time}</span> : null}
            </div>
            {item.detail ? <div className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.detail}</div> : null}
          </div>
        </li>
      ))}
    </ol>
  );
};
