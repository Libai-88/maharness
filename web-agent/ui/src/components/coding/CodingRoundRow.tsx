// ui/src/components/coding/CodingRoundRow.tsx —— 单个轮次卡片：提交/放弃、单轮 diff、回滚确认。
import { Check, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { CodingRoundWire } from '../../generated/contracts';
import { formatWhen, roundHint, roundStatusLabel, shortSha } from './coding-format';
import CodingRoundDiff from './CodingRoundDiff';

interface Props {
  sessionId: string;
  sessionActive: boolean;
  round: CodingRoundWire;
  busy: boolean;
  diffOpen: boolean;
  confirmingRollback: boolean;
  onToggleDiff: (roundId: string) => void;
  onAskRollback: (roundId: string) => void;
  onCancelRollback: () => void;
  onConfirmRollback: (roundId: string) => void;
  onFinish: (roundId: string) => void;
  onCancel: (roundId: string) => void;
}

function RoundMeta({ round }: { round: CodingRoundWire }) {
  const hostRound = round.agent === 'host';
  return (
    <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
      <span>{hostRound ? '手动' : `引擎 ${round.agent}`}</span>
      <span>·</span>
      <span>{formatWhen(round.createdAt)}</span>
    </div>
  );
}

function RoundRefs({ round }: { round: CodingRoundWire }) {
  if (!round.changeId && !round.commitSha) return null;
  return (
    <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-muted-foreground">
      {round.commitSha && <span>commit {shortSha(round.commitSha)}</span>}
      {round.changeId && <span>changeId {round.changeId}</span>}
      {round.digest && <span>digest {round.digest.slice(0, 12)}…</span>}
      <span>{round.filesChanged} 文件</span>
    </p>
  );
}

function RollbackConfirm({
  round,
  busy,
  onCancel,
  onConfirm,
}: {
  round: CodingRoundWire;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div
      data-testid={`coding-rollback-confirm-${round.id}`}
      className="mt-2 rounded-lg border border-destructive/30 bg-destructive/5 px-2.5 py-2"
    >
      <p className="text-[10.5px] leading-relaxed text-destructive">
        将把会话 worktree 重置到本轮开始前（{shortSha(round.baseSha)}
        ），并撤销本轮及之后的所有轮次；主工作区不受影响。工作树必须干净，未提交修改会阻止回滚。
      </p>
      <div className="mt-1.5 flex items-center gap-1.5">
        <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={onConfirm}>
          {busy && <Spinner data-icon="inline-start" />}
          确认回滚
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          取消
        </Button>
      </div>
    </div>
  );
}

function RoundActions({
  sessionActive,
  round,
  busy,
  diffOpen,
  onToggleDiff,
  onAskRollback,
  onFinish,
  onCancel,
}: {
  sessionActive: boolean;
  round: CodingRoundWire;
  busy: boolean;
  diffOpen: boolean;
  onToggleDiff: (roundId: string) => void;
  onAskRollback: (roundId: string) => void;
  onFinish: (roundId: string) => void;
  onCancel: (roundId: string) => void;
}) {
  const running = round.status === 'running';
  const hostRound = round.agent === 'host';
  const canShowDiff = (round.status === 'completed' || round.status === 'rolled_back') && !!round.headSha;
  const canRollback = sessionActive && round.status === 'completed' && !!round.headSha;
  if (!canShowDiff && !canRollback && !(running && hostRound)) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {running && hostRound && (
        <>
          <Button type="button" size="sm" disabled={busy} onClick={() => onFinish(round.id)}>
            {busy ? <Spinner data-icon="inline-start" /> : <Check data-icon="inline-start" />}
            提交本轮
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onCancel(round.id)}>
            <X data-icon="inline-start" />
            放弃本轮
          </Button>
        </>
      )}
      {canShowDiff && (
        <Button type="button" variant="outline" size="sm" onClick={() => onToggleDiff(round.id)}>
          {diffOpen ? '收起本轮 diff' : '查看本轮 diff'}
        </Button>
      )}
      {canRollback && (
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onAskRollback(round.id)}>
          回滚到此轮之前
        </Button>
      )}
    </div>
  );
}

export default function CodingRoundRow(props: Props) {
  const { sessionId, sessionActive, round, busy, diffOpen, confirmingRollback, onToggleDiff, onCancelRollback, onConfirmRollback } = props;
  const failed = round.status === 'failed';
  return (
    <li data-testid={`coding-round-${round.id}`} className="rounded-xl border border-border/70 bg-background/50 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Badge variant={failed ? 'destructive' : 'secondary'} className="font-normal">
            {round.status === 'running' && <Spinner data-icon="inline-start" />}
            {roundStatusLabel(round.status)}
          </Badge>
          <span className="truncate text-xs font-medium">{round.objective || '（未填写目标）'}</span>
        </div>
        <RoundMeta round={round} />
      </div>
      <p className={`mt-1 text-[11px] ${failed ? 'text-destructive' : 'text-muted-foreground'}`}>{roundHint(round)}</p>
      <RoundRefs round={round} />
      <RoundActions
        sessionActive={sessionActive}
        round={round}
        busy={busy}
        diffOpen={diffOpen}
        onToggleDiff={onToggleDiff}
        onAskRollback={props.onAskRollback}
        onFinish={props.onFinish}
        onCancel={props.onCancel}
      />
      {confirmingRollback && (
        <RollbackConfirm round={round} busy={busy} onCancel={onCancelRollback} onConfirm={() => onConfirmRollback(round.id)} />
      )}
      {diffOpen && <CodingRoundDiff sessionId={sessionId} roundId={round.id} />}
    </li>
  );
}
