import type { AutomationRetryPolicy } from './automation-api';

export function formatWaitDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '立即';
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} 分钟`;
  if (ms < 86_400_000) {
    const hours = ms / 3_600_000;
    return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} 小时`;
  }
  const days = ms / 86_400_000;
  return `${Number.isInteger(days) ? days : days.toFixed(1)} 天`;
}

export function retryPolicySummary(item: { retryPolicy?: AutomationRetryPolicy; misfireGraceMs?: number }): string {
  const policy = item.retryPolicy ?? { maxAttempts: 1, backoffMs: 60_000, backoffMultiplier: 2 };
  const retry =
    policy.maxAttempts > 1
      ? `失败重试 ${policy.maxAttempts} 次（${formatWaitDuration(policy.backoffMs)} × ${policy.backoffMultiplier} 退避）`
      : '失败不自动重试';
  const grace = item.misfireGraceMs ?? 86_400_000;
  return `${retry} · ${grace > 0 ? `${formatWaitDuration(grace)}内可补跑` : '不补跑'}`;
}
