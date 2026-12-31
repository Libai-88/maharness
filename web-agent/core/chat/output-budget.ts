import type { ProviderDef } from '../../kernel/plugin-api';
import { modelOutputBudget } from './agent-runtime';

function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * 单轮实际发送给模型的 maxTokens 预算：
 * - 尊重调用方显式传入的 `requestedMaxTokens`（旧实现只看 modelOutputBudget，未登记 maxOutput 的模型被压死为默认 4096，reasoning 模型极易思考触顶）；
 * - 已登记 maxOutput 的模型严格不超过模型物理输出上限；单轮输出均不超过上下文窗口一半，为输入留足空间；
 * - `boost` 供空思考截断恢复临时提升预算，同样受模型物理上限与窗口安全容量双重封顶。
 */
export function resolveTurnOutputBudget(
  provider: ProviderDef,
  model: string,
  window: number,
  requestedMaxTokens?: number,
  boost?: number,
): { limit: number; source: 'model' | 'default' } {
  const base = modelOutputBudget(provider, model, window);
  const capsMax = provider.models?.find((m) => m.modelId === model)?.maxOutput;
  const windowCap = Number.isFinite(window) && window > 0 ? Math.max(2048, Math.floor(window * 0.5)) : Number.MAX_SAFE_INTEGER;
  const hardCap = Math.min(windowCap, positiveInt(capsMax) ? capsMax : Number.MAX_SAFE_INTEGER);
  let limit = base.limit;
  if (positiveInt(requestedMaxTokens)) limit = base.source === 'model' ? Math.min(base.limit, requestedMaxTokens) : requestedMaxTokens;
  if (positiveInt(boost)) limit = Math.max(limit, Math.min(boost, hardCap));
  limit = Math.max(256, Math.min(Math.floor(limit), hardCap));
  return { limit, source: base.source };
}
