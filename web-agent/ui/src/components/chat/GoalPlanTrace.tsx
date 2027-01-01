import { Suspense, lazy } from 'react';
import type { PlanState, TodoCard } from '../../types';
import { tidySentence } from '../../voice';
import { Ban as IconBlock, Check as IconCheck, Circle as IconCircle, ListChecks as IconPlan, Play as IconPlay } from 'lucide-react';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';

const PlanEditorPanel = lazy(() => import('./PlanEditorPanel'));

function planLineStatus(status: string): 'running' | 'error' | 'pending' | undefined {
  if (status === 'in_progress' || status === 'doing') return 'running';
  if (status === 'blocked') return 'error';
  if (status === 'todo') return 'pending';
  return undefined;
}

function StatusIcon({ status }: { status: string }) {
  const icon =
    status === 'done' ? (
      <IconCheck size={13} />
    ) : status === 'in_progress' || status === 'doing' ? (
      <IconPlay size={13} />
    ) : status === 'blocked' ? (
      <IconBlock size={13} />
    ) : (
      <IconCircle size={13} />
    );
  return <TraceIcon>{icon}</TraceIcon>;
}

export default function GoalPlanTrace({ plan, todos }: { plan: PlanState | null; todos: TodoCard[] }) {
  const doneTodos = todos.filter((todo) => todo.status === 'done').length;
  const doneSteps = plan ? plan.steps.filter((step) => step.status === 'done').length : 0;
  const title = plan
    ? `${plan.completed ? '目标已完成' : '目标进行中'}：${tidySentence(plan.objective, 40)}`
    : `待办 ${doneTodos}/${todos.length}`;
  const description = plan ? `${doneSteps}/${plan.steps.length}` : `${doneTodos}/${todos.length}`;
  const total = plan ? plan.steps.length : todos.length;
  const done = plan ? doneSteps : doneTodos;
  return (
    <div className="chat-goal-row min-w-0">
      <Trace data-testid="goal-plan">
        <TraceCollapsible>
          <TraceCollapsibleTrigger className="chat-goal-trigger py-2">
            <TraceLine status={plan && !plan.completed ? 'running' : undefined}>
              <TraceIcon>
                <IconPlan size={13} />
              </TraceIcon>
              <TraceTitle>{title}</TraceTitle>
              <TraceDescription>{description}</TraceDescription>
              {total > 0 && (
                <span className="chat-goal-progress" aria-hidden="true">
                  <span style={{ width: `${Math.round((done / total) * 100)}%` }} />
                </span>
              )}
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="pb-2">
            <Trace>
              {plan && (
                <Suspense fallback={<div className="py-1 text-xs text-muted-foreground">正在加载计划编辑器…</div>}>
                  <PlanEditorPanel plan={plan} />
                </Suspense>
              )}
              {plan?.steps.map((step, index) => (
                <TraceLine key={step.id ?? `${step.title}|${index}`} status={planLineStatus(step.status)}>
                  <StatusIcon status={step.status} />
                  <TraceTitle>
                    {index + 1}. {step.title}
                  </TraceTitle>
                </TraceLine>
              ))}
              {todos.map((todo) => (
                <TraceLine key={todo.id} status={planLineStatus(todo.status)}>
                  <StatusIcon status={todo.status} />
                  <TraceTitle>{todo.title}</TraceTitle>
                  {todo.desc && <TraceDescription className="max-w-[280px] truncate">{todo.desc}</TraceDescription>}
                </TraceLine>
              ))}
            </Trace>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </div>
  );
}
