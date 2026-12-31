/** 计划与待办看板类型（从 types-domain.ts 拆出，Wave 6.6）。 */

type StepStatus = 'pending' | 'in_progress' | 'done' | 'blocked' | 'cancelled';

interface PlanState {
  objective: string;
  steps: { id?: string; title: string; status: StepStatus; note?: string; blockedReason?: string }[];
  revision?: number;
  status?: 'active' | 'completed' | 'cancelled';
  updatedAt?: number;
  workItems?: Array<Record<string, unknown>>;
  current: number;
  completed: boolean;
  createdAt: number;
}

type TodoStatus = 'todo' | 'doing' | 'done' | 'blocked';

type TodoPriority = 'low' | 'medium' | 'high' | 'urgent';

interface TodoCard {
  id: string;
  title: string;
  desc?: string;
  status: TodoStatus;
  priority: TodoPriority;
  source: 'agent' | 'human';
  sessionId?: string;
  order: number;
  createdAt: number;
  updatedAt: number;
}

export type { StepStatus, PlanState, TodoStatus, TodoPriority, TodoCard };
