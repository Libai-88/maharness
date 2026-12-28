import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { PlanState, StepStatus } from '../../types';
import { planGovApi, type PlanStepInput } from '../../utils/plan-api';

interface EditableStep {
  id?: string;
  title: string;
  status: StepStatus;
  note?: string;
}

interface PlanDraft {
  objective: string;
  setObjective: (value: string) => void;
  steps: EditableStep[];
  patchStep: (index: number, patch: Partial<EditableStep>) => void;
  moveStep: (index: number, dir: -1 | 1) => void;
  removeStep: (index: number) => void;
  addStep: () => void;
  confirmCancel: boolean;
  setConfirmCancel: (value: boolean) => void;
}

const STATUS_OPTIONS: Array<{ value: StepStatus; label: string }> = [
  { value: 'pending', label: '待办' },
  { value: 'in_progress', label: '进行中' },
  { value: 'done', label: '完成' },
  { value: 'blocked', label: '受阻' },
];

function toDraft(plan: PlanState | null): { objective: string; steps: EditableStep[] } {
  return {
    objective: plan?.objective ?? '',
    steps: (plan?.steps ?? []).map((s, i) => ({
      id: s.id ?? `s${i + 1}`,
      title: s.title,
      status: s.status,
      ...(s.note ? { note: s.note } : {}),
    })),
  };
}

function planBadge(plan: PlanState): string {
  if (plan.status === 'cancelled') return '已取消';
  if (plan.completed) return '已完成';
  return '进行中';
}

function moveStepIn(steps: EditableStep[], index: number, dir: -1 | 1): EditableStep[] {
  const nextIdx = index + dir;
  if (nextIdx < 0 || nextIdx >= steps.length) return steps;
  const next = [...steps];
  const [item] = next.splice(index, 1);
  next.splice(nextIdx, 0, item!);
  return next;
}

function planSignature(plan: PlanState): string {
  return JSON.stringify({
    objective: plan.objective,
    updatedAt: plan.updatedAt ?? 0,
    revision: plan.revision ?? 0,
    status: plan.status ?? '',
    steps: (plan.steps ?? []).map((s) => [s.id ?? '', s.title, s.status, s.note ?? '']),
  });
}

function usePlanDraft(plan: PlanState): PlanDraft {
  const [objective, setObjective] = useState(() => plan.objective);
  const [steps, setSteps] = useState<EditableStep[]>(() => toDraft(plan).steps);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const syncedSignature = useRef(planSignature(plan));
  useEffect(() => {
    const nextSignature = planSignature(plan);
    if (nextSignature === syncedSignature.current) return;
    syncedSignature.current = nextSignature;
    setObjective(plan.objective);
    setSteps(toDraft(plan).steps);
    setConfirmCancel(false);
  }, [plan]);
  const patchStep = (index: number, patch: Partial<EditableStep>) =>
    setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  const moveStep = (index: number, dir: -1 | 1) => setSteps((prev) => moveStepIn(prev, index, dir));
  const removeStep = (index: number) => setSteps((prev) => prev.filter((_, idx) => idx !== index));
  const addStep = () => setSteps((prev) => [...prev, { title: '', status: 'pending' }]);
  return { objective, setObjective, steps, patchStep, moveStep, removeStep, addStep, confirmCancel, setConfirmCancel };
}

function StepStatusSelect(props: { labelNum: number; status: StepStatus; onChange: (status: StepStatus) => void }) {
  return (
    <select
      className="h-7 rounded border border-input bg-background px-1 text-xs"
      value={props.status}
      aria-label={`步骤 ${props.labelNum} 状态`}
      onChange={(e) => props.onChange(e.target.value as StepStatus)}
    >
      {STATUS_OPTIONS.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

function StepIconButton(props: { label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="size-7"
      disabled={props.disabled}
      aria-label={props.label}
      onClick={props.onClick}
    >
      {props.children}
    </Button>
  );
}

function StepActions(props: {
  index: number;
  total: number;
  removable: boolean;
  onMove: (index: number, dir: -1 | 1) => void;
  onRemove: (index: number) => void;
}) {
  const labelNum = props.index + 1;
  return (
    <div className="flex items-center gap-0.5">
      <StepIconButton label={`上移步骤 ${labelNum}`} disabled={props.index === 0} onClick={() => props.onMove(props.index, -1)}>
        <ArrowUp className="size-3.5" />
      </StepIconButton>
      <StepIconButton
        label={`下移步骤 ${labelNum}`}
        disabled={props.index === props.total - 1}
        onClick={() => props.onMove(props.index, 1)}
      >
        <ArrowDown className="size-3.5" />
      </StepIconButton>
      <StepIconButton label={`删除步骤 ${labelNum}`} disabled={!props.removable} onClick={() => props.onRemove(props.index)}>
        <Trash2 className="size-3.5" />
      </StepIconButton>
    </div>
  );
}

function StepRow(props: {
  index: number;
  step: EditableStep;
  total: number;
  onChange: (index: number, patch: Partial<EditableStep>) => void;
  onMove: (index: number, dir: -1 | 1) => void;
  onRemove: (index: number) => void;
}) {
  const { index, step, total } = props;
  const labelNum = index + 1;
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-background/60 px-2 py-1.5 text-xs"
      data-testid={`plan-step-row-${labelNum}`}
    >
      <StepStatusSelect labelNum={labelNum} status={step.status} onChange={(status) => props.onChange(index, { status })} />
      <Input
        className="h-7 min-w-0 flex-1 text-xs"
        value={step.title}
        aria-label={`步骤 ${labelNum} 标题`}
        data-testid={`plan-step-input-${labelNum}`}
        onChange={(e) => props.onChange(index, { title: e.target.value })}
      />
      <StepActions index={index} total={total} removable={step.status !== 'done'} onMove={props.onMove} onRemove={props.onRemove} />
    </div>
  );
}

function toPayload(steps: EditableStep[]): PlanStepInput[] {
  return steps.map((s) => ({
    ...(s.id ? { id: s.id } : {}),
    title: s.title.trim(),
    status: s.status,
    ...(s.note ? { note: s.note } : {}),
  }));
}

async function savePlanDraft(sessionId: string, plan: PlanState, objective: string, steps: EditableStep[]): Promise<void> {
  if (!sessionId) {
    toast.error('缺少会话 ID，无法保存计划修改');
    return;
  }
  try {
    const res = await planGovApi.update(sessionId, {
      expectedRevision: plan.revision,
      objective: objective.trim(),
      steps: toPayload(steps),
    });
    toast.success(`计划已更新（版本 #${res.plan.revision ?? ''}）`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    toast.error(msg.includes('revision') || msg.includes('已被') ? `保存冲突：${msg}` : `保存失败：${msg}`);
    try {
      await planGovApi.get(sessionId);
    } catch {
      // 忽略刷新失败，保留用户当前草稿
    }
  }
}

async function cancelPlanDraft(sessionId: string, plan: PlanState, reason: string): Promise<boolean> {
  try {
    await planGovApi.cancel(sessionId, reason.trim() || '人工取消计划', plan.revision);
    toast.success('计划已取消，已完成步骤的成果已保留');
    return true;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : String(err));
    return false;
  }
}

function PlanCancelConfirm(props: {
  busy: boolean;
  reason: string;
  onReason: (value: string) => void;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input
        placeholder="取消原因（可选）"
        aria-label="取消原因"
        className="h-7 w-40 text-xs"
        value={props.reason}
        onChange={(e) => props.onReason(e.target.value)}
      />
      <Button
        type="button"
        size="sm"
        variant="destructive"
        className="h-7 text-xs"
        disabled={props.busy}
        onClick={props.onConfirm}
        data-testid="plan-cancel-confirm"
      >
        确认取消
      </Button>
      <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={props.onDismiss}>
        再想想
      </Button>
    </div>
  );
}

function PlanEditorActions(props: {
  draft: PlanDraft;
  busy: boolean;
  canSave: boolean;
  cancelled: boolean;
  cancelReason: string;
  onReason: (value: string) => void;
  onSave: () => void;
  onConfirmCancel: () => void;
}) {
  const { draft } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={draft.addStep} data-testid="plan-add-step">
        <Plus className="mr-1 size-3" /> 新增步骤
      </Button>
      <Button
        type="button"
        size="sm"
        className="h-7 text-xs"
        disabled={props.busy || !props.canSave}
        onClick={props.onSave}
        data-testid="plan-save-edit"
      >
        保存修改
      </Button>
      {draft.confirmCancel ? (
        <PlanCancelConfirm
          busy={props.busy}
          reason={props.cancelReason}
          onReason={props.onReason}
          onConfirm={props.onConfirmCancel}
          onDismiss={() => draft.setConfirmCancel(false)}
        />
      ) : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 text-xs text-destructive"
          disabled={props.busy || props.cancelled}
          onClick={() => draft.setConfirmCancel(true)}
          data-testid="plan-cancel-btn"
        >
          <XCircle className="mr-1 size-3" /> 取消计划
        </Button>
      )}
    </div>
  );
}

function PlanEditorBody(props: {
  plan: PlanState;
  draft: PlanDraft;
  busy: boolean;
  cancelReason: string;
  onReason: (value: string) => void;
  onSave: () => void;
  onConfirmCancel: () => void;
}) {
  const { draft } = props;
  const canSave = draft.steps.length > 0 && draft.steps.every((s) => Boolean(s.title.trim()));
  return (
    <div className="mt-3 flex flex-col gap-2.5" data-testid="plan-editor-panel">
      <Input value={draft.objective} aria-label="计划目标" className="h-8 text-xs" onChange={(e) => draft.setObjective(e.target.value)} />
      {draft.steps.map((step, index) => (
        <StepRow
          key={step.id ?? index}
          index={index}
          step={step}
          total={draft.steps.length}
          onChange={draft.patchStep}
          onMove={draft.moveStep}
          onRemove={draft.removeStep}
        />
      ))}
      <PlanEditorActions
        draft={draft}
        busy={props.busy}
        canSave={canSave}
        cancelled={props.plan.status === 'cancelled'}
        cancelReason={props.cancelReason}
        onReason={props.onReason}
        onSave={props.onSave}
        onConfirmCancel={props.onConfirmCancel}
      />
    </div>
  );
}

export default function PlanEditorPanel({ plan, sessionId: sessionIdProp }: { plan: PlanState; sessionId?: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const draft = usePlanDraft(plan);
  const sessionId = sessionIdProp || new URLSearchParams(window.location.search).get('session') || '';
  const onSave = async () => {
    setBusy(true);
    await savePlanDraft(sessionId, plan, draft.objective, draft.steps);
    setBusy(false);
  };
  const onConfirmCancel = async () => {
    setBusy(true);
    const done = sessionId ? await cancelPlanDraft(sessionId, plan, cancelReason) : false;
    if (done) draft.setConfirmCancel(false);
    setBusy(false);
  };
  return (
    <div className="mt-2 border-t border-border/50 pt-2 text-xs" data-testid="plan-editor-root">
      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
        <span>
          状态：<strong className="text-foreground">{planBadge(plan)}</strong> · 版本 #{plan.revision ?? 0}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          data-testid="plan-editor-toggle"
        >
          <Pencil className="mr-1 size-3" /> {open ? '收起编辑' : '编辑计划'}
        </Button>
      </div>
      {open ? (
        <PlanEditorBody
          plan={plan}
          draft={draft}
          busy={busy}
          cancelReason={cancelReason}
          onReason={setCancelReason}
          onSave={() => void onSave()}
          onConfirmCancel={() => void onConfirmCancel()}
        />
      ) : null}
    </div>
  );
}
