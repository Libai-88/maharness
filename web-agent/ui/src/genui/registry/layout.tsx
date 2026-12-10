import type { ReactNode } from 'react';
import { Children } from 'react';
import { cn } from 'cn';
import { Card as CardShell, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs as UITabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { num, oneOf, records, text } from './props';
import type { GenUiComponent } from './types';

const gapClass = {
  xs: 'gap-1.5',
  sm: 'gap-2.5',
  md: 'gap-3.5',
  lg: 'gap-5',
} as const;

const alignClass = {
  start: 'items-start',
  center: 'items-center',
  end: 'items-end',
  stretch: 'items-stretch',
} as const;

export const Stack: GenUiComponent = ({ props, children }) => {
  const direction = oneOf(props.direction, ['row', 'column'] as const, 'column');
  const gap = oneOf(props.gap, ['xs', 'sm', 'md', 'lg'] as const, 'md');
  const align = oneOf(props.align, ['start', 'center', 'end', 'stretch'] as const, 'stretch');
  return (
    <div className={cn('flex min-w-0', direction === 'row' ? 'flex-row' : 'flex-col', gapClass[gap], alignClass[align])}>{children}</div>
  );
};

export const Grid: GenUiComponent = ({ props, children }) => {
  const cols = Math.max(1, Math.min(4, Math.round(num(props.cols, 2))));
  const gap = oneOf(props.gap, ['xs', 'sm', 'md', 'lg'] as const, 'md');
  const colsClass =
    cols === 1
      ? 'grid-cols-1'
      : cols === 2
        ? 'grid-cols-1 sm:grid-cols-2'
        : cols === 3
          ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
          : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';
  return <div className={cn('grid min-w-0', colsClass, gapClass[gap])}>{children}</div>;
};

export const Card: GenUiComponent = ({ props, children }) => {
  const title = text(props.title);
  const subtitle = text(props.subtitle);
  const tone = oneOf(props.tone, ['default', 'muted', 'accent'] as const, 'default');
  const toneClass =
    tone === 'muted' ? 'bg-muted/35' : tone === 'accent' ? 'border-[color-mix(in_oklab,var(--brand-moss)_28%,var(--border))]' : undefined;
  return (
    <CardShell className={cn('gap-3 py-4 [--card-spacing:--spacing(4)]', toneClass)} data-genui="card">
      {title || subtitle ? (
        <CardHeader className="gap-1">
          {title ? <CardTitle className="text-sm">{title}</CardTitle> : null}
          {subtitle ? <div className="text-xs leading-relaxed text-muted-foreground">{subtitle}</div> : null}
        </CardHeader>
      ) : null}
      <CardContent className={cn('min-w-0', !title && !subtitle && 'pt-0')}>{children}</CardContent>
    </CardShell>
  );
};

interface TabItem {
  id: string;
  label: string;
}

export const Tabs: GenUiComponent = ({ props, children }) => {
  const tabs = records(props.tabs)
    .map((tab): TabItem => ({ id: text(tab.id), label: text(tab.label) }))
    .filter((tab) => tab.id);
  const nodes = Children.toArray(children) as ReactNode[];
  if (tabs.length === 0) {
    return <div className="flex flex-col gap-2.5">{children}</div>;
  }
  const active = text(props.active);
  return (
    <UITabs defaultValue={tabs.some((tab) => tab.id === active) ? active : tabs[0].id} className="gap-3">
      <TabsList className="w-full justify-start overflow-x-auto">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id}>
            {tab.label || tab.id}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab, index) => (
        <TabsContent key={tab.id} value={tab.id} className="min-w-0">
          {nodes[index] ?? null}
        </TabsContent>
      ))}
    </UITabs>
  );
};
