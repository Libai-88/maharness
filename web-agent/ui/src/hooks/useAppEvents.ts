import type { Dispatch, SetStateAction } from 'react';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { subscribeEvents } from '../api';
import type { BusEvent, PlanState, TodoCard, TraceStep } from '../types';

export type SquadState = Record<string, { total: number; done: number; failed: number; running: Record<string, string> }>;

type ApprovalEvent = {
  approvalId: string;
  name: string;
  summary: string;
  sessionId?: string;
  createdAt?: number;
  expiresAt?: number;
  approvalToken?: string;
};

type AppEventOptions = {
  traceIdsRef: { current: Set<string> };
  activeIdRef: { current: string | null };
  recordTraceStep: (step: TraceStep) => void;
  onApprovalFromBus: (event: ApprovalEvent) => void;
  refreshProviders: () => void;
  setLiveState: (state: 'open' | 'down') => void;
  setPlan: Dispatch<SetStateAction<PlanState | null>>;
  setTodos: Dispatch<SetStateAction<TodoCard[]>>;
  setSquad: Dispatch<SetStateAction<SquadState>>;
  onCardEvent?: (event: BusEvent) => void;
};

function applyTraceStep(event: BusEvent, options: AppEventOptions) {
  // 只收本会话的：/api/events 是全局广播，不过滤就会在 A 会话面板里看到 B 会话的步骤
  const step = event.data as TraceStep;
  if (!options.traceIdsRef.current.has(step.traceId)) return;
  options.recordTraceStep(step);
}

function applyPlanUpdated(event: BusEvent, options: AppEventOptions) {
  // 计划同样按会话归属过滤：全局广播里别的会话的目标不该顶到你的窗口上
  const plan = event.data as (PlanState & { sessionId?: string }) | null;
  if (plan?.sessionId && options.activeIdRef.current && plan.sessionId !== options.activeIdRef.current) return;
  options.setPlan(plan);
}

function applyParallelProgress(event: BusEvent, options: AppEventOptions) {
  // 并行小队分头干活的进度：phase=start/done/fail + taskId/objective/total/sessionId
  const data = event.data as {
    phase: 'start' | 'done' | 'fail';
    taskId: string;
    objective: string;
    sessionId?: string;
    total?: number;
  };
  if (!data?.taskId) return;
  const sessionId = data.sessionId ?? options.activeIdRef.current ?? '';
  options.setSquad((previous) => {
    const current = previous[sessionId] ?? { total: 0, done: 0, failed: 0, running: {} };
    const running = { ...current.running };
    if (data.phase === 'start') running[data.taskId] = data.objective;
    else delete running[data.taskId];
    return {
      ...previous,
      [sessionId]: {
        total: data.total ?? current.total,
        done: current.done + (data.phase === 'done' ? 1 : 0),
        failed: current.failed + (data.phase === 'fail' ? 1 : 0),
        running,
      },
    };
  });
}

function applyProviderError(event: BusEvent, options: AppEventOptions, providerToastAt: Map<string, number>) {
  // Provider 健康回报：刷新健康标记 + 即时提示，同类提示 60s 内去重。
  const data = event.data as { providerId: string; providerLabel: string; authFailed: boolean; error: string };
  if (!data?.providerId) return;
  const now = Date.now();
  const last = providerToastAt.get(data.providerId) ?? 0;
  if (now - last < 60_000) return;
  providerToastAt.set(data.providerId, now);
  options.refreshProviders();
  if (data.authFailed) {
    toast.error(`这条线路的钥匙好像过期了（${data.providerLabel}），我已经换了一条接着陪你聊`);
    toast.warning('有空在「设置」里换一下新钥匙', { duration: 5000 });
  } else {
    toast.warning(`${data.providerLabel} 刚才没接上，我换了条线路再说一遍`);
  }
}

function isCardEventType(type: string): boolean {
  return type === 'card.requested' || type === 'card.resolved' || type === 'card.updated' || type === 'coding.updated';
}

function applyEvent(event: BusEvent, options: AppEventOptions, providerToastAt: Map<string, number>) {
  if (event.type === 'trace.step') applyTraceStep(event, options);
  else if (event.type === 'plan.updated') applyPlanUpdated(event, options);
  else if (event.type === 'todo.updated') options.setTodos((event.data as { cards?: TodoCard[] } | null)?.cards ?? []);
  else if (event.type === 'parallel.progress') applyParallelProgress(event, options);
  else if (event.type === 'approval.requested') {
    // 子代理/并行任务的审批经全局事件广播；合并逻辑（去重 + 补凭据）在 useApprovals 内。
    options.onApprovalFromBus(event.data as ApprovalEvent);
  } else if (event.type === 'provider.error') applyProviderError(event, options, providerToastAt);
  else if (event.type === 'provider.ok') options.refreshProviders();
  else if (isCardEventType(event.type)) options.onCardEvent?.(event);
}

/** 全局事件流：轨迹、计划、待办、并行小队、审批与 Provider 健康。 */
export function useAppEvents(options: AppEventOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const providerToastAtRef = useRef(new Map<string, number>());

  useEffect(() => {
    const off = subscribeEvents(
      (event) => applyEvent(event, optionsRef.current, providerToastAtRef.current),
      optionsRef.current.setLiveState,
    );
    return () => {
      off();
    };
  }, []);
}
