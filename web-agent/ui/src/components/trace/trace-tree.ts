import type { TraceStep } from '../../types';
import { buildTraceJsonl } from '../../trace-export';
import { stepElapsed } from './trace-metrics';

export interface TraceTree {
  visible: TraceStep[];
  roots: TraceStep[];
  byParent: Map<string, TraceStep[]>;
  orphans: TraceStep[];
}

/**
 * 步骤树：与改造前逐字一致的分支语义——
 * 有筛选时扁平列出（不挂父子）；无筛选时按 parentId 建树，父步骤不在可见集里的算孤儿。
 * orphans 保持「可见列表倒序」的原始顺序。
 */
export function traceTree(all: TraceStep[], typeFilter: string): TraceTree {
  const visible = typeFilter ? all.filter((step) => step.type === typeFilter) : all;
  const byParent = new Map<string, TraceStep[]>();
  if (typeFilter) return { visible, roots: visible, byParent, orphans: [] };
  for (const step of visible) {
    if (!step.parentId) continue;
    const children = byParent.get(step.parentId) ?? [];
    children.push(step);
    byParent.set(step.parentId, children);
  }
  const roots = visible.filter((step) => !step.parentId);
  const rendered = new Set<string>();
  const walk = (step: TraceStep) => {
    rendered.add(step.id);
    for (const child of byParent.get(step.id) ?? []) walk(child);
  };
  for (const root of roots) walk(root);
  const known = new Set(visible.map((step) => step.id));
  const orphans = [...visible].reverse().filter((step) => !rendered.has(step.id) && !!step.parentId && !known.has(step.parentId));
  return { visible, roots, byParent, orphans };
}

export interface FlatStep {
  key: string;
  step: TraceStep;
  depth: number;
  hasChildren: boolean;
}

/** 把树摊平成要渲染的行：根倒序、子级倒序、孤儿 depth=1、折叠的父步骤不带出子级 */
export function flattenTrace(tree: TraceTree, collapsed: Record<string, boolean>): FlatStep[] {
  const rows: FlatStep[] = [];
  const visit = (step: TraceStep, depth: number) => {
    const children = tree.byParent.get(step.id) ?? [];
    const isCollapsed = !!collapsed[step.id];
    rows.push({ key: step.id, step, depth, hasChildren: children.length > 0 });
    if (!isCollapsed) {
      for (const child of [...children].reverse()) visit(child, depth + 1);
    }
  };
  for (const step of [...tree.roots].reverse()) visit(step, 0);
  for (const step of tree.orphans) {
    rows.push({ key: `orphan-${step.id}`, step, depth: 1, hasChildren: false });
  }
  return rows;
}

/** 本屏可见行里的最大耗时（用于把耗时刻度归一到 0–1） */
export function maxElapsed(rows: FlatStep[], now: number): number {
  let max = 0;
  for (const row of rows) {
    const value = stepElapsed(row.step, now);
    if (value !== undefined && value > max) max = value;
  }
  return max;
}

/** 是否有可展开的详情（与旧实现同一组字段） */
export function hasStepDetails(step: TraceStep): boolean {
  return Boolean(
    step.tokensIn ||
      step.tokensOut ||
      step.cost ||
      step.inputSummary ||
      step.outputSummary ||
      step.error ||
      step.toolVersion ||
      step.sideEffect,
  );
}

/** 导出当前步骤为 JSONL 审计文件（文件名格式与旧实现一致） */
export function exportTraceJsonl(steps: TraceStep[]): void {
  if (!steps.length) return;
  const blob = new Blob([buildTraceJsonl(steps)], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `maharness-trace-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jsonl`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
