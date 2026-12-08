export type ModelChoice = { provider: string; model: string };

/**
 * 顶栏模型选择必须始终由当前会话推导。
 * 会话原模型已不存在（Provider 被删/改名、模型被移除）时，优先退到同一 Provider 的可用模型，
 * 再退到全局第一个模型；不能沿用上一个会话的选择。
 */
export function resolveSessionModel(session: { model: string; provider: string } | undefined, models: ModelChoice[]): ModelChoice | null {
  if (!session) return null;
  const exact = models.find((m) => m.model === session.model && (!session.provider || m.provider === session.provider));
  const sameProvider = models.find((m) => m.provider === session.provider);
  const selected = exact ?? sameProvider ?? models[0];
  return selected ? { provider: selected.provider, model: selected.model } : null;
}
