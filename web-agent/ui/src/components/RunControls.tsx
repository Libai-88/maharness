import { verificationLabel } from '../run-status';
import { useState } from 'react';
import { toast } from 'sonner';
import { activeRun, runLabels, runsApi, type RunInfo } from '../run-api';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
      ? 'bg-brand-highlight text-foreground'
      : verdict === '尚未验证'
        ? 'bg-muted/60 text-muted-foreground'
        : 'bg-destructive/10 text-destructive';
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
      <span className="inline-flex items-center gap-1 rounded-full bg-muted/60 px-2 py-0.5">
        <span className="text-muted-foreground">费用</span>
        <span className="font-medium text-foreground/85 tabular-nums">{cost}</span>
      </span>
      <span className="inline-flex items-center gap-1 rounded-full bg-muted/60 px-2 py-0.5">
        <span className="text-muted-foreground">Token</span>
        <span className="font-medium text-foreground/85 tabular-nums">{run.tokensIn + run.tokensOut}</span>
      </span>
      <span className={cn('inline-flex items-center rounded-full px-2 py-0.5', tone)}>{verdict}</span>
    </div>
  );
}

function RunExecution({ run, onChanged, onResume }: Pick<RunControlsProps, 'run' | 'onChanged' | 'onResume'>) {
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
      {(run.status === 'running' || run.status === 'waiting_approval') && (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          disabled={busy}
          onClick={() => void changeExecution(() => runsApi.pause(run.id).then(onChanged))}
        >
          暂停任务
        </Button>
      )}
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

export default function RunControls({ run, onChanged, onResume, onNew }: RunControlsProps) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const canRework = !activeRun(run) && !run.parentId;
  const submit = async (replace: boolean) => {
    if (!message.trim()) return;
    setBusy(true);
    try {
      if (replace) await onNew(message.trim());
      else await runsApi.supplement(run.id, message.trim());
      setMessage('');
      onChanged();
      if (!replace) toast.success('补充要求已保存，将在下一次模型调用前送达');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Alert className="mx-auto max-w-3xl" data-testid="run-controls">
      <AlertTitle>
        {runLabels[run.status]} · {run.model}
      </AlertTitle>
      <AlertDescription className="flex flex-col gap-2 [&_[data-slot=button]]:rounded-full">
        <RunMeta run={run} />
        {run.billingNotice && <p role="status">{run.billingNotice}</p>}
        {run.billingNotice && !activeRun(run) && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void runsApi
                .acknowledgeBilling(run.id)
                .then(onChanged)
                .catch((error) => toast.error(String(error)))
                .finally(() => setBusy(false));
            }}
          >
            已核对，本次无需处理
          </Button>
        )}
        {run.error && <p>{run.error}</p>}
        {run.problem && <p role="status">{run.problem.hint}</p>}
        <RunExecution run={run} onChanged={onChanged} onResume={onResume} />
        {!!run.supplements?.delivered && <p role="status">补充要求已送达 · {run.supplements.delivered} 条</p>}
        {!!run.supplements?.queued && <p role="status">补充要求待送达 · {run.supplements.queued} 条</p>}
        {activeRun(run) && (
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            aria-expanded={expanded}
            aria-controls="run-message-editor"
            onClick={() => setExpanded((value) => !value)}
          >
            补充或新建任务
          </Button>
        )}
        {activeRun(run) && expanded && (
          <div id="run-message-editor" className="flex flex-col gap-2">
            <Field>
              <FieldLabel htmlFor="run-supplement">当前任务要求</FieldLabel>
              <Textarea
                id="run-supplement"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="补充目标或输入新任务"
                disabled={busy}
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || !message.trim() || run.status === 'stopping'}
                onClick={() => void submit(false)}
              >
                补充当前任务
              </Button>
              <Button size="sm" variant="outline" disabled={busy || !message.trim()} onClick={() => void submit(true)}>
                停止并发起新任务
              </Button>
            </div>
          </div>
        )}
        {canRework && (
          <Button size="sm" variant="outline" className="self-start" onClick={() => setExpanded((value) => !value)}>
            返工
          </Button>
        )}
        {canRework && expanded && (
          <div className="flex flex-col gap-2">
            <Field>
              <FieldLabel htmlFor="run-rework">返工要求</FieldLabel>
              <Textarea id="run-rework" value={message} onChange={(event) => setMessage(event.target.value)} disabled={busy} />
            </Field>
            <Button size="sm" className="self-start" disabled={busy || !message.trim()} onClick={() => void submit(true)}>
              提交返工
            </Button>
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}
