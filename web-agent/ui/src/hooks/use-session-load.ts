import { useEffect, useRef } from 'react';
import { planApi } from '../api';
import type { ChatHandlers } from '../api';
import { runsApi } from '../run-api';
import type { RunInfo } from '../run-api';
import { activeRun, subscribeRun } from '../run-api';
import { replayMessages } from '../replay';
import { runProjection } from '../run-projection';
import { toast } from 'sonner';
import type { ChatMessage, PlanState } from '../types';
import { dispatchPendingBranchDraft } from '../session-branch-events';
import type { useMessagePage } from './use-message-page';

type Paging = ReturnType<typeof useMessagePage>;

interface SessionLoadDeps {
  activeId: string | null;
  focusMessageId: string | null;
  activeIdRef: { current: string | null };
  abortRef: { current: AbortController | null };
  handlerRef: { current: (assistantId: string) => ChatHandlers };
  paging: Paging;
  setCurrentRun: (run: RunInfo | null) => void;
  setStreaming: (value: boolean) => void;
  setPlan: (plan: PlanState | null) => void;
  setMessages: (update: ChatMessage[] | ((previous: ChatMessage[]) => ChatMessage[])) => void;
}

async function resumeSessionRun(
  run: RunInfo,
  history: ChatMessage[],
  surface: ReturnType<typeof runProjection.openSession>,
  deps: SessionLoadDeps,
  ac: AbortController,
): Promise<void> {
  const { abortRef, handlerRef, setStreaming, setMessages } = deps;
  abortRef.current?.abort();
  abortRef.current = ac;
  const existing = history.find((message) => message.role === 'assistant' && message.runId === run.id);
  const assistantId = existing?.id ?? `run-${run.id}`;
  const bubble: ChatMessage = {
    id: assistantId,
    runId: run.id,
    role: 'assistant',
    content: '',
    streaming: true,
    tools: [],
    narration: [],
    ts: existing?.ts ?? run.createdAt,
    view: existing?.view,
  };
  setMessages(existing ? history.map((message) => (message.id === assistantId ? bubble : message)) : [...history, bubble]);
  await subscribeRun(run.id, handlerRef.current(assistantId), ac.signal, 0, { store: runProjection, surface });
  if (ac.signal.aborted) setStreaming(false);
}

async function applyLoadedSession(
  activeId: string,
  data: [Awaited<ReturnType<typeof runsApi.latestRoot>>, Awaited<ReturnType<Paging['loadInitial']>>, { plan: PlanState | null } | null],
  surface: ReturnType<typeof runProjection.openSession>,
  deps: SessionLoadDeps,
  ac: AbortController,
): Promise<void> {
  if (ac.signal.aborted || deps.activeIdRef.current !== activeId) return;
  const [rows, page, plan] = data;
  const history = replayMessages(page.messages);
  deps.setPlan(plan?.plan ?? null);
  deps.paging.apply(page);
  const run = rows.find((row: { parentId?: string }) => !row.parentId);
  deps.setCurrentRun(run ?? null);
  if (run && activeRun(run)) await resumeSessionRun(run, history, surface, deps, ac);
  else {
    deps.setMessages(history);
    deps.setStreaming(false);
    dispatchPendingBranchDraft(activeId);
  }
}

/* 切会话装载：历史回放 + 计划 + 当前 run 续播。镜像 ref 由 App 注入。 */
export function useSessionLoad(deps: SessionLoadDeps) {
  const { activeId, focusMessageId, paging, setCurrentRun, setStreaming, abortRef } = deps;
  const focusRef = useRef(focusMessageId);
  focusRef.current = focusMessageId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只随会话切换重装载；同会话焦点跳转交给滚动定位组件，避免重订阅活动流
  useEffect(() => {
    if (!activeId) return;
    setCurrentRun(null);
    setStreaming(false);
    paging.reset();
    const ac = new AbortController();
    const surface = runProjection.openSession(activeId);
    setStreaming(true);
    void Promise.all([
      runsApi.latestRoot(activeId),
      paging.loadInitial(activeId, focusRef.current),
      planApi.get(activeId).catch(() => null),
    ])
      .then((data) => applyLoadedSession(activeId, data, surface, deps, ac))
      .catch((error) => {
        if (!ac.signal.aborted) {
          setStreaming(false);
          toast.error(String(error));
        }
      });
    return () => {
      ac.abort();
      if (abortRef.current === ac) abortRef.current = null;
      runProjection.fence(surface);
    };
  }, [activeId]);
}
