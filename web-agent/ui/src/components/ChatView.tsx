import type { Material, MaterialRef } from '../material-api';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './chat/chat-theme.css';
import type { RunInfo } from '../run-api';
import type { ApprovalItem, ChatMessage, PlanState, TodoCard } from '../types';
import { buildChatTimeline } from '../chat/model';
import { buildSessionOutline } from '../chat/outline';
import SessionOutline from './chat/SessionOutline';
import ApprovalList from './chat/ApprovalList';
import GoalPlanTrace from './chat/GoalPlanTrace';
import { useChatComposer } from '../hooks/useChatComposer';
import { AGENT_NAME, money } from '../voice';
import ChatThread from './chat/ChatThread';
import LegacyCheckpoint from './LegacyCheckpoint';
import ChatComposer from './chat/ChatComposer';
import { Coins as IconCoin, LockKeyhole as IconLock, ArrowLeftRight as IconSwitch } from 'lucide-react';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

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
  const patTimerRef = useRef(0);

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
    if (!approvals.length) return;
    setNowTick(Date.now());
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [approvals.length]);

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
    () => buildSessionOutline(timeline, { activeRunId: activeRun?.id, waitingApproval: approvals.length > 0 }),
    [timeline, activeRun?.id, approvals.length],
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
      {(providerAuthFailed || role || budgetHit) && (
        <div className="mx-auto flex w-full max-w-3xl min-w-0 max-h-[min(18dvh,10rem)] shrink-0 flex-col gap-2 overflow-y-auto px-5 pt-3 sm:px-8">
          {providerAuthFailed && (
            <Alert title={providerAuthFailed.lastError}>
              <IconLock />
              <AlertTitle>线路凭据失效</AlertTitle>
              <AlertDescription>
                {AGENT_NAME}的一条线路钥匙过期了（{providerAuthFailed.label}），请在模型设置中检查。
              </AlertDescription>
              <AlertAction>
                <Button variant="outline" size="xs" onClick={onOpenSettings}>
                  去换钥匙
                </Button>
              </AlertAction>
            </Alert>
          )}
          {role && (
            <Alert data-testid="role-banner">
              <IconSwitch />
              <AlertTitle>角色接管</AlertTitle>
              <AlertDescription>这件事现在由「{role}」接手。</AlertDescription>
              <AlertAction>
                <Button variant="outline" size="xs" onClick={onRoleReset}>
                  换回{AGENT_NAME}
                </Button>
              </AlertAction>
            </Alert>
          )}
          {budgetHit && (
            <Alert data-testid="budget-banner">
              <IconCoin />
              <AlertTitle>预算用完了</AlertTitle>
              <AlertDescription>
                已用 {money(budgetHit.cost)} / 预算 {money(budgetHit.budget)}，做完的事都留在上面了。
              </AlertDescription>
              <AlertAction>
                <Button variant="outline" size="xs" onClick={onOpenSettings}>
                  去调预算
                </Button>
              </AlertAction>
            </Alert>
          )}
        </div>
      )}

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
        blocking={approvals.length > 0 ? <ApprovalList approvals={approvals} nowTick={nowTick} onApproval={onApproval} /> : undefined}
        details={
          runDetails || plan || todos.length > 0 ? (
            <>
              {runDetails}
              {(plan || todos.length > 0) && <GoalPlanTrace plan={plan} todos={todos} />}
            </>
          ) : undefined
        }
      />
    </section>
  );
}
