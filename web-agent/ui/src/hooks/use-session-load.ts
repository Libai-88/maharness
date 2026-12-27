import { useEffect } from 'react';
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

/* 切会话装载：历史回放 + 计划 + 当前 run 续播。镜像 ref 由 App 注入。 */
export function useSessionLoad(deps: SessionLoadDeps) {
  const { activeId, focusMessageId, activeIdRef, abortRef, handlerRef, paging, setCurrentRun, setStreaming, setPlan, setMessages } = deps;
  useEffect(() => {
    if (!activeId) return;
    setCurrentRun(null);
    setStreaming(false);
    paging.reset();
    const ac = new AbortController();
    const surface = runProjection.openSession(activeId);
    setStreaming(true);
    void Promise.all([runsApi.list(activeId), paging.loadInitial(activeId, focusMessageId), planApi.get(activeId).catch(() => null)])
      .then(async ([rows, page, plan]) => {
        if (ac.signal.aborted || activeIdRef.current !== activeId) return;
        const history = replayMessages(page.messages);
        setPlan(plan?.plan ?? null);
        paging.apply(page);
        const run = rows.find((row: { parentId?: string }) => !row.parentId);
        setCurrentRun(run ?? null);
        if (run && activeRun(run)) {
          abortRef.current?.abort();
          abortRef.current = ac;
          let existing: ChatMessage | undefined;
          for (const message of history) {
            if (message.role === 'assistant' && message.runId === run.id) existing = message;
          }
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
        } else {
          setMessages(history);
          setStreaming(false);
          dispatchPendingBranchDraft(activeId);
        }
      })
      .catch((error) => {
        if (!ac.signal.aborted) {
          setStreaming(false);
          toast.error(String(error));
        }
      });
    return () => {
      ac.abort();
      abortRef.current?.abort();
      runProjection.fence(surface);
    };
  }, [activeId, focusMessageId]);
}
