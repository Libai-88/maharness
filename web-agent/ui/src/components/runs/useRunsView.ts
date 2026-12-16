// ui/src/components/runs/useRunsView.ts —— 运行记录页状态：轮询、复盘选择、检视定位
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { runsApi, type RunInfo } from '../../run-api';

export interface LedgerItem {
  id: string;
  title: string;
  executionSessionId?: string;
}

/** 轮询运行列表与关联事项；读取失败保留已有列表并显示错误。 */
export function useRunLedger() {
  const [items, setItems] = useState<LedgerItem[]>([]);
  const [runs, setRuns] = useState<RunInfo[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    void api<{ items: LedgerItem[] }>('/api/items')
      .then((value) => setItems(value.items))
      .catch(() => {});
  }, []);
  const refresh = useCallback(
    () =>
      runsApi
        .list()
        .then(setRuns)
        .catch((reason) => setError(String(reason))),
    [],
  );
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [refresh]);
  return { items, runs, error, refresh };
}

function differentModel(reviewable: RunInfo[], id: string, run: RunInfo): boolean {
  const selectedRun = reviewable.find((item) => item.id === id);
  return !!selectedRun && (selectedRun.providerId !== run.providerId || selectedRun.model !== run.model);
}

/** 复盘选择：仅顶层已结束运行，最多 10 条且保持同一原始模型。 */
export function useReviewSelection(runs: RunInfo[]) {
  const [reviewIds, setReviewIds] = useState<string[]>([]);
  const reviewable = runs.filter((run) => !run.parentId && ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status));
  const selectedReviewRuns = reviewable.filter((run) => reviewIds.includes(run.id));
  const toggleReview = (run: RunInfo) => {
    setReviewIds((current) => {
      if (current.includes(run.id)) return current.filter((id) => id !== run.id);
      if (current.length >= 10 || current.some((id) => differentModel(reviewable, id, run))) return current;
      return [...current, run.id];
    });
  };
  return { reviewIds, reviewable, selectedReviewRuns, toggleReview };
}

/** 检视台选中状态；窄屏点选后定位到检视台，并尊重减少动效偏好。 */
export function useRunInspection() {
  const [selected, setSelected] = useState<RunInfo | null>(null);
  const dockRef = useRef<HTMLElement>(null);
  const inspect = (run: RunInfo) => {
    setSelected(run);
    if (typeof window === 'undefined' || !window.matchMedia('(max-width: 1199px)').matches) return;
    requestAnimationFrame(() => {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      dockRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    });
  };
  return { selected, inspect, close: () => setSelected(null), dockRef };
}
