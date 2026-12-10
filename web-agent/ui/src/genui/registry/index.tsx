import { Table } from './Table';
import type { ComponentRegistry, ComponentRenderProps } from '@json-render/react';
import { Callout, Button, Form } from './actions';
import { Badge, KeyValue, List, Metric, Text, Timeline } from './data';
import { Card, Grid, Stack, Tabs } from './layout';
import { Diff, Chart, Media, Progress } from './visual';
import { FileTree, SourceList } from './sources';
import type { GenUiComponent, GenUiProps } from './types';

/**
 * 引擎把 props 放在 element 上；组件作者只接收 props + children。
 * 适配层只有这一处，后续换引擎也只改这里。
 */
const adapt = (component: GenUiComponent) => (ctx: ComponentRenderProps<GenUiProps>) =>
  component({ props: ctx.element.props ?? {}, children: ctx.children });

/** 目录名 → 渲染器。目录外组件到不了这里（校验先挡一层）。 */
export const registry: ComponentRegistry = {
  Stack: adapt(Stack),
  Grid: adapt(Grid),
  Card: adapt(Card),
  Tabs: adapt(Tabs),
  Text: adapt(Text),
  List: adapt(List),
  KeyValue: adapt(KeyValue),
  Metric: adapt(Metric),
  Badge: adapt(Badge),
  Table: adapt(Table),
  Timeline: adapt(Timeline),
  Chart: adapt(Chart),
  Progress: adapt(Progress),
  Diff: adapt(Diff),
  Media: adapt(Media),
  FileTree: adapt(FileTree),
  SourceList: adapt(SourceList),
  Button: adapt(Button),
  Form: adapt(Form),
  Callout: adapt(Callout),
};

/** 未知组件的兜底：不抛错、不吞掉兄弟节点。 */
export const UnknownComponent = ({ element }: ComponentRenderProps<GenUiProps>) => (
  <div className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
    未知组件：{element.type}
  </div>
);
