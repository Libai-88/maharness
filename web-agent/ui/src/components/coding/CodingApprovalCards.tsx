import { useEffect, useRef, useState, type RefObject } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import SessionCards from '@/components/chat/SessionCards';
import type { CardActionInput, CardViewWire } from '../../cards-api';
import { errorText, formatWhen, shortSha } from './coding-format';

interface Props {
  cards: CardViewWire[];
  onRespond: (card: CardViewWire, action: CardActionInput) => Promise<void>;
}

const STATUS_LABEL: Record<string, string> = {
  pending: '等待审批',
  approved: '已批准，执行中…',
  executed: '已执行',
  failed: '执行失败',
  rejected: '已拒绝',
  expired: '已过期，未执行',
  cancelled: '已取消',
};

function prSummary(result: Record<string, unknown>): string {
  const number = typeof result.prNumber === 'number' ? `#${result.prNumber}` : '';
  return `PR ${number}：${String(result.head ?? '')} → ${String(result.base ?? '')}`.trim();
}

function pushSummary(result: Record<string, unknown>): string {
  return `已推送 ${String(result.remote ?? '')}/${String(result.branch ?? '')} @ ${shortSha(String(result.headSha ?? ''))}`;
}

function deleteSummary(result: Record<string, unknown>): string {
  return `已删除分支 ${String(result.branch ?? '')}${result.remoteDeleted ? '（含远端）' : ''}`;
}

function mergeSummary(result: Record<string, unknown>): string {
  return `已合并 ${String(result.branch ?? '')} → ${String(result.baseBranch ?? '')} @ ${shortSha(String(result.mergedSha ?? ''))}`;
}

function resultSummary(result?: Record<string, unknown>): string {
  if (!result) return '';
  const action = typeof result.action === 'string' ? result.action : '';
  if (action === 'pr') return prSummary(result);
  if (action === 'push') return pushSummary(result);
  if (action === 'delete_branch') return deleteSummary(result);
  if (action === 'merge') return mergeSummary(result);
  return '';
}

function ApprovalMeta({ card }: { card: CardViewWire }) {
  return (
    <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-muted-foreground">
      {typeof card.payload.headSha === 'string' && <span>head {shortSha(card.payload.headSha)}</span>}
      {typeof card.payload.targetBaseSha === 'string' && <span>base {shortSha(card.payload.targetBaseSha)}</span>}
      {typeof card.payload.digest === 'string' && <span>digest {card.payload.digest.slice(0, 12)}…</span>}
      <span>{formatWhen(card.createdAt)}</span>
    </p>
  );
}

function ApprovalOutcome({ card, error }: { card: CardViewWire; error: string }) {
  const prUrl = typeof card.result?.prUrl === 'string' && /^https?:\/\//i.test(card.result.prUrl) ? card.result.prUrl : '';
  const summary = card.status === 'executed' ? resultSummary(card.result) : '';
  const rawConflicts = card.result?.conflicts;
  const conflicts = Array.isArray(rawConflicts) ? rawConflicts.filter((item): item is string => typeof item === 'string') : [];
  const message = card.error || error;
  return (
    <>
      {!!summary && <p className="mt-1.5 text-[11px] text-emerald-600">{summary}</p>}
      {!!prUrl && (
        <a
          className="mt-1 inline-block text-[11px] font-medium text-primary underline-offset-2 hover:underline"
          href={prUrl}
          target="_blank"
          rel="noreferrer"
        >
          在 GitHub 查看 PR
        </a>
      )}
      {!!message && <p className="mt-1.5 text-[11px] text-destructive">{message}</p>}
      {conflicts.length > 0 && (
        <div
          data-testid={`coding-approval-conflicts-${card.id}`}
          className="mt-1.5 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-1.5"
        >
          <p className="text-[10.5px] font-medium text-destructive">冲突文件（可调整会话后重新发起合并审批）</p>
          <p className="mt-0.5 break-all font-mono text-[10px] text-destructive/90">{conflicts.join(', ')}</p>
        </div>
      )}
    </>
  );
}

const DESTRUCTIVE_ACTIONS = new Set(['delete_branch', 'merge']);

function isDestructive(card: CardViewWire): boolean {
  return typeof card.payload.action === 'string' && DESTRUCTIVE_ACTIONS.has(card.payload.action);
}

function ApprovalConfirm({
  card,
  busy,
  onCancel,
  onConfirm,
}: {
  card: CardViewWire;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const roleRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    roleRef.current?.focus();
  }, []);
  const actionLabel = card.payload.action === 'delete_branch' ? '删除分支' : '合并分支';
  return (
    <div
      ref={roleRef}
      role="alertdialog"
      aria-label={`确认${actionLabel}`}
      aria-describedby={`approval-confirm-desc-${card.id}`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        } else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
          event.preventDefault();
          if (!busy) onConfirm();
        }
      }}
      className="mt-2 rounded-lg border border-destructive/35 bg-destructive/5 px-2.5 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <p id={`approval-confirm-desc-${card.id}`} className="text-[11px] font-medium text-destructive">
        确认{actionLabel}「{String(card.payload.branch ?? '')}」？该操作会改动仓库状态。
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant="destructive" disabled={busy} aria-keyshortcuts="Enter" onClick={onConfirm}>
          确认执行
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} aria-keyshortcuts="Escape" onClick={onCancel}>
          取消
        </Button>
        <span className="text-[10px] text-muted-foreground">Enter 确认 · Esc 取消</span>
      </div>
    </div>
  );
}

function ApprovalButtons({
  busy,
  confirmRef,
  onDecide,
}: {
  busy: 'approve' | 'reject' | null;
  confirmRef?: RefObject<HTMLButtonElement | null>;
  onDecide: (approved: boolean) => void;
}) {
  return (
    <div className="mt-2 flex items-center gap-1.5">
      <Button ref={confirmRef} type="button" size="sm" disabled={!!busy} onClick={() => onDecide(true)}>
        {busy === 'approve' ? <Spinner data-icon="inline-start" /> : <Check data-icon="inline-start" />}
        批准执行
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={!!busy} onClick={() => onDecide(false)}>
        {busy === 'reject' ? <Spinner data-icon="inline-start" /> : <X data-icon="inline-start" />}
        拒绝
      </Button>
    </div>
  );
}

function ApprovalCardItem({ card, onRespond }: { card: CardViewWire; onRespond: Props['onRespond'] }) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const decide = async (approved: boolean) => {
    setConfirming(false);
    setBusy(approved ? 'approve' : 'reject');
    setError('');
    try {
      await onRespond(card, { approved });
    } catch (reason) {
      setError(errorText(reason));
      setBusy(null);
    }
  };
  const cancelConfirm = () => {
    setConfirming(false);
    window.setTimeout(() => confirmRef.current?.focus(), 0);
  };
  return (
    <li data-testid={`coding-approval-card-${card.id}`} className="rounded-xl border border-border/75 bg-background/50 px-3 py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium">{card.title}</p>
          {card.body && <p className="mt-0.5 whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground">{card.body}</p>}
        </div>
        <Badge variant={card.status === 'failed' ? 'destructive' : 'secondary'} className="shrink-0 font-normal">
          {STATUS_LABEL[card.status] ?? card.status}
        </Badge>
      </div>
      <ApprovalMeta card={card} />
      {card.status === 'pending' && !confirming && (
        <ApprovalButtons
          busy={busy}
          confirmRef={confirmRef}
          onDecide={(approved) => (approved && isDestructive(card) ? setConfirming(true) : void decide(approved))}
        />
      )}
      {card.status === 'pending' && confirming && (
        <ApprovalConfirm card={card} busy={!!busy} onCancel={cancelConfirm} onConfirm={() => void decide(true)} />
      )}
      <ApprovalOutcome card={card} error={error} />
    </li>
  );
}

function ApprovalGroup({ title, cards, onRespond }: { title: string; cards: CardViewWire[]; onRespond: Props['onRespond'] }) {
  if (!cards.length) return null;
  return (
    <div className="mt-3">
      <p className="text-[10.5px] font-medium text-muted-foreground">{title}</p>
      <ul className="mt-1.5 flex flex-col gap-2">
        {cards.map((card) => (
          <ApprovalCardItem key={card.id} card={card} onRespond={onRespond} />
        ))}
      </ul>
    </div>
  );
}

export default function CodingApprovalCards({ cards, onRespond }: Props) {
  const approvalCards = cards.filter((card) => card.kind === 'approval');
  const pendingApprovals = approvalCards.filter((card) => card.status === 'pending');
  const history = approvalCards.filter((card) => card.status !== 'pending').slice(0, 8);
  const pendingInputs = cards.filter((card) => card.kind !== 'approval' && card.status === 'pending');
  const empty = !pendingInputs.length && !approvalCards.length;

  return (
    <section className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)]" data-testid="coding-cards">
      <div className="flex items-center gap-1.5">
        <ShieldAlert className="size-3.5 text-muted-foreground" />
        <p className="text-xs font-semibold">审批卡与密钥登记</p>
      </div>
      {pendingInputs.length > 0 && (
        <div className="mt-2.5">
          <SessionCards cards={pendingInputs} nowTick={Date.now()} onRespond={onRespond} />
        </div>
      )}
      {empty && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          暂无审批或密钥卡片；push / PR / merge / 删除分支和「登记 GitHub Token」会在这里出现。
        </p>
      )}
      <ApprovalGroup title="待你审批" cards={pendingApprovals} onRespond={onRespond} />
      <ApprovalGroup title="最近审批记录" cards={history} onRespond={onRespond} />
    </section>
  );
}
