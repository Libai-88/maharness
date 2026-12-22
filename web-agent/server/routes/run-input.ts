import { validateTaskContract, type TaskCriterion } from '../../kernel/task-verifier';
import { RunError } from '../run-service';

export function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1_000_000)
    throw new RunError(400, 'INVALID_INPUT', `${label}必须是有效文本`);
  return value;
}
export function explicitNumber(value: unknown, label: string): number | undefined {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new RunError(400, 'INVALID_INPUT', `${label}必须是非负数`);
  return value;
}
export function harnessProfile(value: unknown): 'guided' | 'freehand' | undefined {
  if (value === undefined) return undefined;
  if (value !== 'guided' && value !== 'freehand') throw new RunError(400, 'INVALID_INPUT', '模型面档位只能是 guided 或 freehand');
  return value;
}
export function agentMode(value: unknown): 'minimal' | 'standard' | 'full' | undefined {
  if (value === undefined) return undefined;
  if (value !== 'minimal' && value !== 'standard' && value !== 'full')
    throw new RunError(400, 'INVALID_INPUT', 'Agent 模式只能是 minimal、standard 或 full');
  return value;
}
export function flag(value: unknown, label: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new RunError(400, 'INVALID_INPUT', `${label} 必须是布尔值`);
  return value;
}

/** 验收条件入参校验：数量上限与任务契约冲突提前拒绝，避免创建后才发现无效验收。 */
export function resolveAcceptance(body: Record<string, unknown>): TaskCriterion[] | undefined {
  if (body.acceptance !== undefined && (!Array.isArray(body.acceptance) || body.acceptance.length > 100))
    throw new RunError(400, 'INVALID_INPUT', '验收条件必须为数组');
  const acceptance = body.acceptance as TaskCriterion[] | undefined;
  if (!acceptance) return acceptance;
  const issues = validateTaskContract({ objective: text(body.message, '消息'), acceptance });
  if (issues.length) throw new RunError(400, 'INVALID_ACCEPTANCE', issues.join('；'));
  return acceptance;
}
