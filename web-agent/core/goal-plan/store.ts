import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type StepStatus = 'pending' | 'in_progress' | 'done' | 'blocked' | 'cancelled';
export interface PlanStep {
  id?: string;
  title: string;
  status: StepStatus;
  note?: string;
  blockedReason?: string;
  updatedAt?: number;
}
export interface PlanWorkItem {
  id: string;
  objective: string;
  expectedArtifacts: string[];
  acceptance: string[];
  dependsOn: string[];
  evidenceRefs: string[];
  estimatedTokens: number;
}

export type PlanLifecycleStatus = 'active' | 'completed' | 'cancelled';

export interface PlanState {
  objective: string;
  steps: PlanStep[];
  workItems?: PlanWorkItem[];
  current: number;
  completed: boolean;
  createdAt: number;
  updatedAt?: number;
  revision?: number;
  status?: PlanLifecycleStatus;
  cancelledAt?: number;
  updatedBy?: 'agent' | 'user';
  lastEditReason?: string;
}

export const MAX_PLANS = 50;

const STATUSES = new Set<StepStatus>(['pending', 'in_progress', 'done', 'blocked', 'cancelled']);

function normalizeStep(value: unknown, index: number): PlanStep | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (typeof item.title !== 'string' || !STATUSES.has(item.status as StepStatus)) return null;
  return {
    id: typeof item.id === 'string' && item.id ? item.id : `s${index + 1}`,
    title: item.title,
    status: item.status as StepStatus,
    ...(typeof item.note === 'string' ? { note: item.note } : {}),
    ...(typeof item.blockedReason === 'string' ? { blockedReason: item.blockedReason } : {}),
    ...(Number.isFinite(item.updatedAt) ? { updatedAt: Number(item.updatedAt) } : {}),
  };
}

function normalizeWorkItem(value: unknown): PlanWorkItem | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== 'string' || typeof item.objective !== 'string') return null;
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((entry): entry is string => typeof entry === 'string') : []);
  return {
    id: item.id,
    objective: item.objective,
    expectedArtifacts: strings(item.expectedArtifacts),
    acceptance: strings(item.acceptance),
    dependsOn: strings(item.dependsOn),
    evidenceRefs: strings(item.evidenceRefs),
    estimatedTokens: Number.isFinite(item.estimatedTokens) ? Math.max(0, Math.trunc(Number(item.estimatedTokens))) : 0,
  };
}

function normalizeLifecycle(raw: Record<string, unknown>): PlanLifecycleStatus {
  if (raw.status === 'cancelled') return 'cancelled';
  if (raw.status === 'completed' || raw.completed === true) return 'completed';
  return 'active';
}

function optionalPlanMeta(raw: Record<string, unknown>): Partial<PlanState> {
  return {
    ...(Number.isFinite(raw.updatedAt) ? { updatedAt: Number(raw.updatedAt) } : {}),
    ...(Number.isFinite(raw.cancelledAt) ? { cancelledAt: Number(raw.cancelledAt) } : {}),
    ...(raw.updatedBy === 'user' || raw.updatedBy === 'agent' ? { updatedBy: raw.updatedBy } : {}),
    ...(typeof raw.lastEditReason === 'string' ? { lastEditReason: raw.lastEditReason } : {}),
  };
}

function normalizePlan(value: unknown): PlanState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.objective !== 'string' || !Array.isArray(raw.steps)) return null;
  const steps = raw.steps.map((entry, i) => normalizeStep(entry, i));
  const validSteps = steps.filter((s): s is PlanStep => s !== null);
  if (validSteps.length === 0 && raw.steps.length > 0) return null;
  const workItems = Array.isArray(raw.workItems) ? raw.workItems.map(normalizeWorkItem).filter((w): w is PlanWorkItem => w !== null) : [];
  const lifecycle = normalizeLifecycle(raw);
  return {
    objective: raw.objective,
    steps: validSteps,
    ...(workItems.length ? { workItems } : {}),
    current: Number.isFinite(raw.current) ? Math.max(0, Math.trunc(Number(raw.current))) : 0,
    completed: raw.completed === true,
    createdAt: Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : Date.now(),
    revision: Number.isFinite(raw.revision) ? Math.max(0, Math.trunc(Number(raw.revision))) : 0,
    status: lifecycle,
    ...optionalPlanMeta(raw),
  };
}

/** 步骤级状态机：只允许有意义的迁移；done/cancelled 可重新打开，但会清除计划完成位。 */
export function canTransition(from: StepStatus, to: StepStatus): boolean {
  if (from === to) return true;
  switch (from) {
    case 'pending':
      return to === 'in_progress' || to === 'done' || to === 'blocked';
    case 'in_progress':
      return to === 'pending' || to === 'done' || to === 'blocked';
    case 'blocked':
      return to === 'pending' || to === 'in_progress';
    case 'done':
      return to === 'pending' || to === 'in_progress';
    case 'cancelled':
      return to === 'pending';
    default:
      return false;
  }
}

export function loadPlans(file: string): Map<string, PlanState> {
  const plans = new Map<string, PlanState>();
  try {
    if (!existsSync(file)) return plans;
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    const entries = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.entries(raw as Record<string, unknown>) : [];
    for (const [key, value] of entries) {
      const plan = normalizePlan(value);
      if (plan) plans.set(key, plan);
    }
    while (plans.size > MAX_PLANS) {
      const oldest = plans.keys().next().value;
      if (oldest === undefined) break;
      plans.delete(oldest);
    }
  } catch {
    return new Map();
  }
  return plans;
}

export function savePlans(file: string, plans: Map<string, PlanState>): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(plans), null, 2), 'utf8');
    renameSync(tmp, file);
  } catch {
    /* 持久化失败不阻断对话 */
  }
}
