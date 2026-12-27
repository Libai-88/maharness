import type { Material, MaterialRef } from '../material-api';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './chat/chat-theme.css';
import type { RunInfo } from '../run-api';
import type { ApprovalItem, ChatMessage, PlanState, TodoCard } from '../types';
import { buildChatTimeline } from '../chat/model';
import { buildSessionOutline } from '../chat/outline';
import SessionOutline from './chat/SessionOutline';
import ChatBanners from './chat/ChatBanners';
import ChatWaitingArea from './chat/ChatWaitingArea';
import GoalPlanTrace from './chat/GoalPlanTrace';
import { useCards } from '../hooks/useCards';
import { useChatComposer } from '../hooks/useChatComposer';
import ChatThread from './chat/ChatThread';
import { MessageActionsContext } from './chat/message-actions';
import MessageEditDialog from './chat/MessageEditDialog';
import { useMessageBranchEdit } from './chat/use-message-branch-edit';
import LegacyCheckpoint from './LegacyCheckpoint';
import ChatComposer from './chat/ChatComposer';

interface Props {
  initialMaterial?: { material: Material; quote?: string };
  onMaterialAttached?: () => void;
  runControls?: import('react').ReactNode;
  runDetails?: import('react').ReactNode;
  outlineSlot?: HTMLDivElement | null;
  activeRun?: RunInfo | null;
  onQueueSupplement?: (text: string) => Promise<unknown>;
  onRunChanged?: () => void;
  messages: ChatMessage[];
  hasEarlierMessages?: boolean;
  loadingEarlierMessages?: boolean;
  onLoadEarlierMessages?: () => void;
  streaming: boolean;
  onSend: (text: string, materials?: MaterialRef[], requestKey?: string, images?: string[]) => void;
  pendingInference?: { objective: string; rationale: string; confidence: number } | null;
  onConfirmInference?: (objective: string, acceptance: string) => void;
  onStop: () => void;
  hasModels: boolean;
  approvals: ApprovalItem[];
  onApproval: (id: string, approved: boolean) => void;
  plan: PlanState | null;
  todos?: TodoCard[];
  modelLabel?: string;
  modelTag?: string;
  models?: import('../types').ModelInfo[];
  onSelectModel?: (id: string) => void;
  selectedModelId?: string;
  chatPrefs?: import('../hooks/use-chat-prefs').ChatPrefs;
  onChatPrefsChange?: (patch: Partial<import('../hooks/use-chat-prefs').ChatPrefs>) => void;
  streamStatus?: string | null;
  squad?: { total: number; done: number; failed: number; running: Record<string, string> };
  role?: string;
  onRoleReset?: () => void;
  budgetHit?: { cost: number; budget: number } | null;
  sessionCost?: number;
  onSystemMsg?: (content: string) => void;
  sessionKey?: string;
  onRemoveMessage?: (id: string) => void;
  providerAuthFailed?: { label: string; lastError: string } | null;
  onOpenSettings?: () => void;
  /** 搜索结果点击后要定位的消息 id；仅影响滚动与高亮。 */
  focusMessageId?: string | null;
}

export default function ChatView({
  initialMaterial,
  onMaterialAttached,
  runControls,
  runDetails,
  outlineSlot,
  activeRun,
  onQueueSupplement,
  onRunChanged,
  messages,
  hasEarlierMessages = false,
  loadingEarlierMessages = false,
  onLoadEarlierMessages,
  streaming,
  onSend,
  onStop,
  hasModels,
  approvals,
  onApproval,
  plan,
  todos = [],
  modelLabel = '',
  modelTag = '',
  models = [],
  onSelectModel,
  selectedModelId,
  chatPrefs,
  onChatPrefsChange,
  streamStatus,
  squad,
  role,
  onRoleReset,
  budgetHit,
  sessionCost = 0,
  onSystemMsg,
  sessionKey,
  onRemoveMessage,
  providerAuthFailed,
  onOpenSettings,
  pendingInference,
  onConfirmInference,
  focusMessageId,
}: Props) {
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [patId, setPatId] = useState<string | null>(null);
  const { editingMessage, clearEditing, messageActions, submitEdit } = useMessageBranchEdit(sessionKey, streaming);
  const patTimerRef = useRef(0);
  const { cards, respond: onCardRespond } = useCards(sessionKey);

  const composer = useChatComposer({
    onSend,
    onStop,
    streaming,
    sessionKey,
    pendingInference,
    activeRunId: activeRun?.id,
    onQueueSupplement,
  });
  useEffect(() => {
    if (initialMaterial) {
      composer.addMaterial(initialMaterial.material, initialMaterial.quote);
      onMaterialAttached?.();
    }
  }, [initialMaterial, composer.addMaterial, onMaterialAttached]);

  useEffect(() => {
    if (!approvals.length && !cards.length) return;
    setNowTick(Date.now());
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [approvals.length, cards.length]);

  useEffect(() => () => window.clearTimeout(patTimerRef.current), []);
  const resend = useCallback(
    (text: string, requestKey?: string, images?: string[]) => {
      if ((text.trim() || images?.length) && !streaming) onSend(text, undefined, requestKey, images);
    },
    [streaming, onSend],
  );
  const patAgent = useCallback(
    (id: string) => {
      const lines = [
        '你拍了拍「maharness」的小脑袋，它愉快地摇了摇尾巴',
        '你拍了拍「maharness」，它说：在的在的，随叫随到',
        '你拍了拍「maharness」，它头顶冒出了一个小羊角',
      ];
      onSystemMsg?.(lines[Math.floor(Math.random() * lines.length)]);
      setPatId(id);
      window.clearTimeout(patTimerRef.current);
      patTimerRef.current = window.setTimeout(() => setPatId(null), 1100);
    },
    [onSystemMsg],
  );

  const timeline = useMemo(() => buildChatTimeline(messages, streamStatus), [messages, streamStatus]);
  const outline = useMemo(
    () => buildSessionOutline(timeline, { activeRunId: activeRun?.id, waitingApproval: approvals.length > 0 || cards.length > 0 }),
    [timeline, activeRun?.id, approvals.length, cards.length],
  );
  const [outlineActiveId, setOutlineActiveId] = useState<string | null>(null);
  const [jumpRequest, setJumpRequest] = useState<{ anchorId: string; nonce: number } | null>(null);
  const jumpNonce = useRef(0);
  const jumpFromOutline = useCallback((anchorId: string) => {
    setOutlineActiveId(anchorId);
    setJumpRequest({ anchorId, nonce: ++jumpNonce.current });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换会话时清掉上一会话的目录选中态与跳转请求
  useEffect(() => {
    setJumpRequest(null);
    setOutlineActiveId(null);
    clearEditing();
  }, [sessionKey]);
  useEffect(() => {
    if (focusMessageId) setJumpRequest(null);
  }, [focusMessageId]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      if (!outline.length) return;
      event.preventDefault();
      const current = outline.findIndex((entry) => entry.anchorId === outlineActiveId);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = current < 0 ? (step > 0 ? 0 : outline.length - 1) : Math.max(0, Math.min(outline.length - 1, current + step));
      jumpFromOutline(outline[next].anchorId);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [outline, outlineActiveId, jumpFromOutline]);

  const hour = new Date().getHours();
  const greet =
    hour < 5
      ? '夜深了'
      : hour < 9
        ? '早上好'
        : hour < 12
          ? '上午好'
          : hour < 14
            ? '中午好'
            : hour < 18
              ? '下午好'
              : hour < 23
                ? '晚上好'
                : '夜深了';

  return (
    <section aria-label="聊天" className="chat-clear relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {outlineSlot &&
        createPortal(<SessionOutline entries={outline} activeAnchorId={outlineActiveId} onJump={jumpFromOutline} />, outlineSlot)}
      <ChatBanners
        providerAuthFailed={providerAuthFailed}
        role={role}
        budgetHit={budgetHit}
        onOpenSettings={onOpenSettings}
        onRoleReset={onRoleReset}
      />

      <MessageActionsContext.Provider value={messageActions}>
        <ChatThread
          key={sessionKey}
          timeline={timeline}
          hasModels={hasModels}
          hasEarlierMessages={hasEarlierMessages}
          loadingEarlierMessages={loadingEarlierMessages}
          onLoadEarlierMessages={onLoadEarlierMessages}
          onSend={onSend}
          onDraft={(value) => composer.setInput((previous) => [previous.trim(), value].filter(Boolean).join('\n\n'))}
          canResend={!streaming}
          onResend={resend}
          modelTag={modelTag}
          squad={squad}
          pattedId={patId}
          onPat={patAgent}
          onQuote={composer.quoteMessage}
          onRemove={onRemoveMessage}
          greet={greet}
          streaming={streaming}
          onOpenSettings={onOpenSettings}
          focusMessageId={focusMessageId}
          jumpRequest={jumpRequest}
          outlineEntries={outline}
          onOutlineActiveChange={setOutlineActiveId}
        />
      </MessageActionsContext.Provider>

      <ChatComposer
        sessionKey={sessionKey}
        composer={composer}
        streaming={streaming}
        run={activeRun}
        onRunChanged={onRunChanged ?? (() => undefined)}
        hasModels={hasModels}
        sessionCost={sessionCost}
        models={models}
        modelLabel={modelLabel}
        selectedModelId={selectedModelId}
        onSelectModel={onSelectModel}
        chatPrefs={chatPrefs}
        onChatPrefsChange={onChatPrefsChange}
        onStop={onStop}
        pendingInference={pendingInference}
        onConfirmInference={onConfirmInference}
        top={
          <>
            <LegacyCheckpoint sessionId={sessionKey} disabled={streaming} onSend={onSend} />
            {runControls}
          </>
        }
        blocking={
          approvals.length > 0 || cards.length > 0 ? (
            <ChatWaitingArea approvals={approvals} cards={cards} nowTick={nowTick} onApproval={onApproval} onCardRespond={onCardRespond} />
          ) : undefined
        }
        details={
          runDetails || plan || todos.length > 0 ? (
            <>
              {runDetails}
              {(plan || todos.length > 0) && <GoalPlanTrace plan={plan} todos={todos} />}
            </>
          ) : undefined
        }
      />
      <MessageEditDialog
        message={editingMessage}
        onOpenChange={(open) => {
          if (!open) clearEditing();
        }}
        onSubmit={submitEdit}
      />
    </section>
  );
}
