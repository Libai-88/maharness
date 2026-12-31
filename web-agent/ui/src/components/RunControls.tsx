import { verificationLabel } from '../run-status';
import { useState } from 'react';
import { m } from 'motion/react';
import { rise } from '../motion/tokens';
import { toast } from 'sonner';
import { activeRun, runLabels, runsApi, type RunInfo } from '../run-api';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Field, FieldLabel } from '@/components/ui/field';
import { cn } from '@/lib/utils';

/** 费用 / Token / 验收结论：三枚小徽标，别让它们挤成一串灰字。 */
export function RunMeta({ run }: { run: RunInfo }) {
  const cost =
    run.usageStatus === 'unknown'
      ? run.cost > 0
        ? `已知部分 $${run.cost.toFixed(4)}`
        : '未知'
      : run.usageStatus
        ? `$${run.cost.toFixed(4)}${run.usageStatus === 'estimated' ? '（估算）' : ''}`
        : '待记录';
  const verdict = verificationLabel(run.verification);
  const tone =
    verificationLabel(run.verification).includes('通过') && !verdict.includes('未通过')
      ? 'bg-state-success/15 text-state-success'
      : verdict === '尚未验证'
        ? 'bg-muted/60 text-muted-foreground'
        : 'bg-state-danger/10 text-state-danger';
  return (
    <span className="chat-run-meta flex flex-wrap items-center gap-1.5 text-[11px]">
      <span className="inline-flex items-center gap-1 rounded-full bg-muted/60 px-2 py-0.5">
        <span className="text-muted-foreground">费用</span>
        <span className="font-medium text-foreground/85 tabular-nums">{cost}</span>
      </span>
      <span className="inline-flex items-center gap-1 rounded-full bg-muted/60 px-2 py-0.5">
        <span className="text-muted-foreground">Token</span>
        <span className="font-medium text-foreground/85 tabular-nums">{run.tokensIn + run.tokensOut}</span>
      </span>
      <span className={cn('inline-flex items-center rounded-full px-2 py-0.5', tone)}>{verdict}</span>
    </span>
  );
}

function RunExecution({ run, onResume }: Pick<RunControlsProps, 'run' | 'onResume'>) {
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<{ message: string; code?: string }>();
  const expired = run.deadlineAt !== undefined && run.deadlineAt <= Date.now();
  const exhausted = run.budgetPolicy === 'enforce' && run.budgetUsd !== undefined && run.cost >= run.budgetUsd;
  const resumeBlocked =
    [
      'CHECKPOINT_MISSING',
      'CHECKPOINT_INCOMPLETE',
      'DEADLINE_EXCEEDED',
      'BUDGET_EXHAUSTED',
      'TURN_LIMIT_REACHED',
      'FILE_VERSION_CONFLICT',
      'MATERIAL_NOT_FOUND',
      'EFFECT_OUTCOME_UNKNOWN',
    ].includes(actionError?.code ?? '') ||
    expired ||
    exhausted;
  const changeExecution = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(undefined);
    try {
      await action();
    } catch (error) {
      setActionError({
        message: error instanceof Error ? error.message : String(error),
        code: (error as { code?: string } | undefined)?.code,
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {actionError && <p role="alert">{actionError.message}</p>}
      {run.status === 'interrupted' && !run.parentId && (
        <>
          {resumeBlocked && <p>{expired ? '任务截止时间已过。' : exhausted ? '任务剩余额度不足。' : ''}可在下方查看已保存的文件。</p>}
          <Button size="sm" variant="secondary" disabled={busy || resumeBlocked} onClick={() => void changeExecution(onResume)}>
            {busy ? '正在恢复…' : '继续任务'}
          </Button>
        </>
      )}
    </>
  );
}

interface RunControlsProps {
  run: RunInfo;
  onChanged: () => void;
  onResume: () => Promise<void>;
  onNew: (message: string) => Promise<void>;
}

function statusDot(status: RunInfo['status']): string {
  if (status === 'running' || status === 'queued') return 'bg-state-success';
  if (status === 'waiting_approval') return 'bg-state-warning';
  if (status === 'failed') return 'bg-state-danger';
  if (status === 'interrupted') return 'bg-muted-foreground';
  return 'bg-muted-foreground/60';
}

function RunNoticeBlock({ run, busy, onAcknowledge }: { run: RunControlsProps['run']; busy: boolean; onAcknowledge: () => void }) {
  return (
    <>
      {run.billingNotice && <p role="status">{run.billingNotice}</p>}
      {run.billingNotice && !activeRun(run) && (
        <Button size="sm" variant="outline" className="self-start" disabled={busy} onClick={onAcknowledge}>
          已核对，本次无需处理
        </Button>
      )}
      {run.error && <p className="text-xs text-state-danger">{run.error}</p>}
      {run.problem && (
        <p role="status" className="text-xs text-muted-foreground">
          {run.problem.hint}
        </p>
      )}
    </>
  );
}

function ReworkEditor({
  message,
  setMessage,
  busy,
  onSubmit,
}: {
  message: string;
  setMessage: (value: string) => void;
  busy: boolean;
  onSubmit: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 pt-1">
      <Field>
        <FieldLabel htmlFor="run-rework">返工要求</FieldLabel>
        <Textarea id="run-rework" value={message} onChange={(event) => setMessage(event.target.value)} disabled={busy} />
      </Field>
      <Button size="sm" className="self-start" disabled={busy || !message.trim()} onClick={onSubmit}>
        提交返工
      </Button>
    </div>
  );
}

async function submitRunRework(
  message: string,
  onNew: (text: string) => Promise<unknown> | unknown,
  onChanged: () => void,
  setMessage: (v: string) => void,
  setBusy: (b: boolean) => void,
): Promise<void> {
  if (!message.trim()) return;
  setBusy(true);
  try {
    await onNew(message.trim());
    setMessage('');
    onChanged();
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
  } finally {
    setBusy(false);
  }
}

function ackBillingWithBusy(runId: string, onChanged: () => void, setBusy: (b: boolean) => void): void {
  setBusy(true);
  void runsApi
    .acknowledgeBilling(runId)
    .then(onChanged)
    .catch((error) => toast.error(String(error)))
    .finally(() => setBusy(false));
}

export default function RunControls({ run, onChanged, onResume, onNew }: RunControlsProps) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const canRework = !activeRun(run) && !run.parentId;
  return (
    <m.div
      data-testid="run-controls"
      data-status={run.status}
      data-motion="run-strip"
      variants={rise}
      initial="hidden"
      animate="visible"
      className="chat-run-strip flex min-w-0 flex-col gap-1.5 rounded-xl border border-border/70 bg-card/85 px-3 py-2 shadow-2xs"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className={cn('size-1.5 shrink-0 rounded-full', statusDot(run.status))} aria-hidden="true" />
        <span className="text-[13px] font-medium">
          {runLabels[run.status]} · {run.model}
        </span>
        <RunMeta run={run} />
      </div>
      <RunNoticeBlock run={run} busy={busy} onAcknowledge={() => ackBillingWithBusy(run.id, onChanged, setBusy)} />
      <div className="flex flex-wrap items-center gap-2 [&_[data-slot=button]]:rounded-full">
        <RunExecution run={run} onResume={onResume} />
        {!!run.supplements?.delivered && (
          <span className="text-[11px] text-muted-foreground">补充要求已送达 · {run.supplements.delivered} 条</span>
        )}
        {!!run.supplements?.queued && <span className="text-[11px] text-state-warning">补充要求待送达 · {run.supplements.queued} 条</span>}
        {canRework && (
          <Button size="sm" variant="outline" className="self-start" onClick={() => setExpanded((value) => !value)}>
            返工
          </Button>
        )}
      </div>
      {canRework && expanded && (
        <ReworkEditor
          message={message}
          setMessage={setMessage}
          busy={busy}
          onSubmit={() => void submitRunRework(message, onNew, onChanged, setMessage, setBusy)}
        />
      )}
    </m.div>
  );
}
