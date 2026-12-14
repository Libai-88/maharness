import type { Dispatch, SetStateAction } from 'react';
import { useCallback } from 'react';
import type { ChatMessage, PlanState } from '../types';
import type { RunInfo } from '../run-api';

type Options = {
  abortRef: { current: AbortController | null };
  resetPage: () => void;
  clearTraceSteps: () => void;
  traceIdsRef: { current: Set<string> };
  setStreaming: (streaming: boolean) => void;
  setCurrentRun: (run: RunInfo | null) => void;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setPlan: Dispatch<SetStateAction<PlanState | null>>;
  setBudgetHit: (hit: { cost: number; budget: number } | null) => void;
  setSessionCost: (cost: number) => void;
  setStreamStatus: (status: string | null) => void;
  setPendingInference: (pending: { objective: string; rationale: string; confidence: number } | null) => void;
};

/** 会话视图重置：切会话、建会话、删掉最后一个会话、/clear 共用同一套清理。 */
export function useSessionViewReset(options: Options) {
  const { abortRef, resetPage, clearTraceSteps, traceIdsRef } = options;
  const { setStreaming, setCurrentRun, setMessages, setPlan, setBudgetHit, setSessionCost, setStreamStatus, setPendingInference } = options;
  return useCallback(() => {
    abortRef.current?.abort();
    setStreaming(false);
    setCurrentRun(null);
    setMessages([]);
    resetPage();
    clearTraceSteps();
    traceIdsRef.current.clear();
    setPlan(null);
    setBudgetHit(null);
    setSessionCost(0);
    setStreamStatus(null);
    setPendingInference(null);
  }, [
    abortRef,
    resetPage,
    clearTraceSteps,
    traceIdsRef,
    setStreaming,
    setCurrentRun,
    setMessages,
    setPlan,
    setBudgetHit,
    setSessionCost,
    setStreamStatus,
    setPendingInference,
  ]);
}
