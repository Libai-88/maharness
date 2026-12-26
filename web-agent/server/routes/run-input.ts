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
/** 正整数参数（如 CLI --max-turns）：拒绝小数、0 与超出上限的值。 */
export function positiveInteger(value: unknown, label: string, max = 500): number | undefined {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new RunError(400, 'INVALID_INPUT', `${label}必须是 1-${max} 的整数`);
  }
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

/** 旧对话入口的消息校验：允许带图空消息，其余沿用非空、长度与编码限制。 */
export function legacyMessageText(body: Record<string, unknown>): string {
  const hasImages = Array.isArray(body.images) && body.images.length > 0;
  const message = body.message === undefined && hasImages ? '' : body.message;
  if (typeof message !== 'string' || (!message.trim() && !hasImages) || message.length > 1_000_000)
    throw new RunError(400, 'INVALID_MESSAGE', '消息不能为空或超出长度限制');
  if (/\uFFFD|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(message))
    throw new RunError(400, 'INVALID_ENCODING', '消息包含无法识别的编码字符');
  return message;
}

/** 允许带图消息省略文字；没有图片时空消息仍按原有规则拒绝。 */
export function messageText(body: Record<string, unknown>): string {
  const hasImages = Array.isArray(body.images) && body.images.length > 0;
  if (hasImages && (body.message === undefined || (typeof body.message === 'string' && !body.message.trim()))) return '';
  return text(body.message, '消息');
}

/** 验收条件入参校验：数量上限与任务契约冲突提前拒绝，避免创建后才发现无效验收。 */
export function resolveAcceptance(body: Record<string, unknown>, objective: string): TaskCriterion[] | undefined {
  if (body.acceptance !== undefined && (!Array.isArray(body.acceptance) || body.acceptance.length > 100))
    throw new RunError(400, 'INVALID_INPUT', '验收条件必须为数组');
  const acceptance = body.acceptance as TaskCriterion[] | undefined;
  if (!acceptance) return acceptance;
  const issues = validateTaskContract({ objective: objective || '（图片）', acceptance });
  if (issues.length) throw new RunError(400, 'INVALID_ACCEPTANCE', issues.join('；'));
  return acceptance;
}
