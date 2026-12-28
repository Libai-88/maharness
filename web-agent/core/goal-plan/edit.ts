/**
 * 计划人工编辑 / 重排 / 取消的纯函数实现（对标 Claude Code plan mode 与 OpenHands plan 修订）：
 * - revision 乐观锁防并发覆盖；步骤稳定 id 保证已完成进度与 note 不丢；
 * - 不可变更新（返回新 PlanState），不就地篡改 store 引用；
 * - 取消计划把未完成步骤置 cancelled 并保留已完成步骤。
 */
import type { PlanLifecycleStatus, PlanState, StepStatus } from './store';

export const MAX_PLAN_STEPS = 20;

export type EditPlanFailure = { ok: false; code: string; error: string; currentRevision?: number };
export type EditPlanSuccess = { ok: true; plan: PlanState };
export type EditPlanResult = EditPlanFailure | EditPlanSuccess;

const STEP_STATUSES = new Set<StepStatus>(['pending', 'in_progress', 'done', 'blocked', 'cancelled']);

function revisionOf(plan: PlanState): number {
  return Number.isFinite(plan.revision) ? Number(plan.revision) : 0;
}

function checkRevision(plan: PlanState, expected?: number): EditPlanFailure | undefined {
  if (expected !== undefined && expected !== revisionOf(plan)) {
    return {
      ok: false,
      code: 'PLAN_REVISION_CONFLICT',
      error: `计划已被他人或模型更新（期望 revision=${expected}，当前=${revisionOf(plan)}），请刷新后重试`,
      currentRevision: revisionOf(plan),
    };
  }
  return undefined;
}

function firstActiveIndex(steps: PlanState['steps']): number {
  const idx = steps.findIndex((s) => s.status !== 'done' && s.status !== 'cancelled');
  return idx >= 0 ? idx : Math.max(0, steps.length - 1);
}

function nextStepId(used: Set<string>): string {
  let n = 1;
  while (used.has(`s${n}`)) n++;
  used.add(`s${n}`);
  return `s${n}`;
}

function derivePlanStatus(plan: PlanState): PlanState['status'] {
  if (plan.status === 'cancelled') return 'cancelled';
  return plan.completed ? 'completed' : 'active';
}

export function ensurePlanIds(plan: PlanState): PlanState {
  const used = new Set<string>();
  return {
    ...plan,
    revision: revisionOf(plan),
    status: derivePlanStatus(plan),
    steps: plan.steps.map((step, i) => {
      const preferred = step.id && !used.has(step.id) ? step.id : nextStepId(used);
      used.add(preferred);
      return { ...step, id: preferred || `s${i + 1}` };
    }),
  };
}

type RawStepInput = { id?: string; title: string; status?: StepStatus; note?: string };

function resolveStepStatus(status: StepStatus | undefined, old: PlanState['steps'][number] | undefined): StepStatus {
  return status && STEP_STATUSES.has(status) ? status : (old?.status ?? 'pending');
}

function stepNoteFields(
  raw: RawStepInput,
  old: PlanState['steps'][number] | undefined,
  status: StepStatus,
): { note?: string; blockedReason?: string } {
  if (raw.note === undefined && !old?.note) return {};
  const note = raw.note !== undefined ? String(raw.note).slice(0, 1000) : String(old?.note ?? '');
  const reasonSource = raw.note ?? old?.note;
  if (status === 'blocked' && reasonSource) return { note, blockedReason: String(reasonSource) };
  return { note };
}

function buildEditedSteps(
  oldSteps: PlanState['steps'],
  inputSteps: RawStepInput[],
  now: number,
): { ok: true; steps: PlanState['steps'] } | EditPlanFailure {
  const oldById = new Map(oldSteps.map((s) => [s.id, s]));
  const historicalIds = new Set(oldSteps.flatMap((s) => (s.id ? [s.id] : [])));
  const used = new Set<string>();
  const steps: PlanState['steps'] = [];
  for (const raw of inputSteps) {
    const title = String(raw.title ?? '').trim();
    if (!title || title.length > 200) return { ok: false, code: 'PLAN_STEP_TITLE_INVALID', error: '每个步骤标题须为 1-200 字' };
    const old = raw.id && !used.has(raw.id) ? oldById.get(raw.id) : undefined;
    let id = old?.id;
    if (!id || used.has(id)) id = nextStepId(historicalIds);
    used.add(id);
    historicalIds.add(id);
    const status = resolveStepStatus(raw.status, old);
    steps.push({ id, title, status, ...stepNoteFields(raw, old, status), updatedAt: now });
  }
  return { ok: true, steps };
}

function validateEditInput(input: { objective?: string; steps?: unknown }): EditPlanFailure | undefined {
  if (input.objective !== undefined && (String(input.objective).trim().length < 1 || String(input.objective).trim().length > 500)) {
    return { ok: false, code: 'PLAN_OBJECTIVE_INVALID', error: '目标描述须为 1-500 字' };
  }
  const len = Array.isArray(input.steps) ? input.steps.length : -1;
  if (len < 1 || len > MAX_PLAN_STEPS) {
    return { ok: false, code: 'PLAN_STEPS_INVALID', error: `步骤数量须在 1-${MAX_PLAN_STEPS} 之间` };
  }
  return undefined;
}

function nextStatusAfterEdit(plan: PlanState): PlanLifecycleStatus {
  if (plan.status === 'cancelled') return 'active';
  return plan.completed ? 'completed' : 'active';
}

export function editPlanSteps(
  source: PlanState,
  input: {
    objective?: string;
    steps: Array<{ id?: string; title: string; status?: StepStatus; note?: string }>;
    expectedRevision?: number;
    actor?: 'user' | 'agent';
    reason?: string;
  },
  now = Date.now(),
): EditPlanResult {
  const revErr = checkRevision(source, input.expectedRevision);
  if (revErr) return revErr;
  const plan = ensurePlanIds(source);
  const inputErr = validateEditInput(input);
  if (inputErr) return inputErr;
  const objective = String(input.objective ?? plan.objective).trim();
  const built = buildEditedSteps(plan.steps, input.steps, now);
  if (!built.ok) return built;
  const cancelled = plan.status === 'cancelled';
  const next: PlanState = {
    ...plan,
    objective,
    steps: built.steps,
    current: firstActiveIndex(built.steps),
    completed: cancelled ? false : plan.completed,
    revision: revisionOf(plan) + 1,
    updatedAt: now,
    updatedBy: input.actor ?? 'user',
    status: nextStatusAfterEdit(plan),
    ...(input.reason?.trim() ? { lastEditReason: String(input.reason).trim().slice(0, 500) } : {}),
  };
  delete next.cancelledAt;
  return { ok: true, plan: next };
}

export function reorderPlan(source: PlanState, orderIds: string[], expectedRevision?: number, now = Date.now()): EditPlanResult {
  const revErr = checkRevision(source, expectedRevision);
  if (revErr) return revErr;
  const plan = ensurePlanIds(source);
  const currentIds = plan.steps.map((s) => s.id!);
  const idSet = new Set(currentIds);
  if (
    !Array.isArray(orderIds) ||
    orderIds.length !== currentIds.length ||
    orderIds.some((id) => !idSet.has(id)) ||
    new Set(orderIds).size !== idSet.size
  ) {
    return { ok: false, code: 'PLAN_ORDER_MISMATCH', error: 'order 必须是当前全部步骤 id 的一次不重复排列' };
  }
  const byId = new Map(plan.steps.map((s) => [s.id, s]));
  const steps = orderIds.map((id) => ({ ...byId.get(id)! }));
  return {
    ok: true,
    plan: {
      ...plan,
      steps,
      current: firstActiveIndex(steps),
      revision: revisionOf(plan) + 1,
      updatedAt: now,
      updatedBy: 'user',
      status: plan.status === 'cancelled' ? 'cancelled' : plan.completed ? 'completed' : 'active',
    },
  };
}

export function cancelPlan(source: PlanState, reason?: string, expectedRevision?: number, now = Date.now()): EditPlanResult {
  const revErr = checkRevision(source, expectedRevision);
  if (revErr) return revErr;
  const plan = ensurePlanIds(source);
  if (plan.status === 'cancelled') return { ok: true, plan };
  const trimmed = String(reason ?? '')
    .trim()
    .slice(0, 500);
  const steps = plan.steps.map((s) =>
    s.status === 'done'
      ? s
      : {
          ...s,
          status: 'cancelled' as StepStatus,
          ...(trimmed ? { note: s.note ? `${s.note}；取消原因：${trimmed}` : `取消原因：${trimmed}` } : {}),
          updatedAt: now,
        },
  );
  return {
    ok: true,
    plan: {
      ...plan,
      steps,
      completed: false,
      status: 'cancelled',
      cancelledAt: now,
      revision: revisionOf(plan) + 1,
      updatedAt: now,
      updatedBy: 'user',
      ...(trimmed ? { lastEditReason: trimmed } : {}),
    },
  };
}
