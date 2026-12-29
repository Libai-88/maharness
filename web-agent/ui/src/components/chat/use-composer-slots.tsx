import { type Dispatch, type SetStateAction, useCallback, useMemo } from 'react';
import type { ApprovalItem, PlanState, TodoCard } from '../../types';
import type { CardActionInput, CardViewWire } from '../../cards-api';
import type { MaterialRef } from '../../material-api';
import LegacyCheckpoint from '../LegacyCheckpoint';
import ChatWaitingArea from './ChatWaitingArea';
import GoalPlanTrace from './GoalPlanTrace';

interface ComposerSlotInputs {
  sessionKey?: string;
  streaming: boolean;
  onSend: (text: string, materials?: MaterialRef[], requestKey?: string, images?: string[]) => void;
  runControls?: React.ReactNode;
  runDetails?: React.ReactNode;
  plan: PlanState | null;
  todos: TodoCard[];
  approvals: ApprovalItem[];
  cards: CardViewWire[];
  nowTick: number;
  onApproval: (id: string, approved: boolean) => void;
  onCardRespond: (card: CardViewWire, action: CardActionInput) => Promise<void>;
  setInput: Dispatch<SetStateAction<string>>;
}

/** 集中提供 ChatComposer 的 top / blocking / details JSX 与 ChatThread onDraft 回调的稳定引用。 */
export function useComposerSlots({
  sessionKey,
  streaming,
  onSend,
  runControls,
  runDetails,
  plan,
  todos,
  approvals,
  cards,
  nowTick,
  onApproval,
  onCardRespond,
  setInput,
}: ComposerSlotInputs) {
  const top = useMemo(
    () => (
      <>
        <LegacyCheckpoint sessionId={sessionKey} disabled={streaming} onSend={onSend} />
        {runControls}
      </>
    ),
    [onSend, runControls, sessionKey, streaming],
  );

  const blocking = useMemo(
    () =>
      approvals.length > 0 || cards.length > 0 ? (
        <ChatWaitingArea approvals={approvals} cards={cards} nowTick={nowTick} onApproval={onApproval} onCardRespond={onCardRespond} />
      ) : undefined,
    [approvals, cards, nowTick, onApproval, onCardRespond],
  );

  const details = useMemo(
    () =>
      runDetails || plan || todos.length > 0 ? (
        <>
          {runDetails}
          {(plan || todos.length > 0) && <GoalPlanTrace plan={plan} todos={todos} />}
        </>
      ) : undefined,
    [plan, runDetails, todos],
  );

  const onDraft = useCallback(
    (value: string) => {
      setInput((previous) => [previous.trim(), value].filter(Boolean).join('\n\n'));
    },
    [setInput],
  );

  return { top, blocking, details, onDraft };
}
