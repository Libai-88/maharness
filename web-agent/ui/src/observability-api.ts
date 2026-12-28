// ui/src/observability-api.ts —— 观测、成本预算与工具治理 API 客户端。
import { api, authHeaders } from './http';
import type {
  CacheDiagnosisView,
  CostAttributionItem,
  CostBudgetView,
  OtelConfigView,
  OtelStatusView,
  PluginOpsView,
  ProviderRateLimitView,
  SubagentCostView,
  ToolProfileItem,
} from './observability-types';

export type CostGroupBy = 'model' | 'provider' | 'session' | 'day';

export const observabilityApi = {
  toolProfiles: () => api<{ ok: boolean; profiles: ToolProfileItem[]; disabled: string[] }>('/api/tool-ops/profiles'),
  setDisabledTools: (disabled: string[]) =>
    api<{ ok: boolean; disabled: string[] }>('/api/tool-ops/disabled', { method: 'PUT', body: JSON.stringify({ disabled }) }),
  otel: () => api<{ ok: boolean; config: OtelConfigView; status: OtelStatusView }>('/api/observability/otel'),
  saveOtel: (input: Partial<OtelConfigView>) =>
    api<{ ok: boolean; config: OtelConfigView; status: OtelStatusView }>('/api/observability/otel', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  flushOtel: () => api<{ ok: boolean; status: OtelStatusView }>('/api/observability/otel/flush', { method: 'POST' }),
  budget: () => api<CostBudgetView>('/api/observability/budget'),
  saveBudget: (input: { monthlyLimitUsd: number; dailyLimitUsd: number; warnThresholdsPct: number[] }) =>
    api<CostBudgetView>('/api/observability/budget', { method: 'PUT', body: JSON.stringify(input) }),
  dismissBudgetAlert: (id: string) =>
    api<{ ok: boolean; removed: boolean }>('/api/observability/budget/dismiss', { method: 'POST', body: JSON.stringify({ id }) }),
  attribution: (groupBy: CostGroupBy) =>
    api<{ ok: boolean; groupBy: string; rows: CostAttributionItem[] }>(`/api/observability/cost-attribution?groupBy=${groupBy}`),
  cacheDiagnostics: () => api<CacheDiagnosisView>('/api/observability/cache-diagnostics'),
  providerRateLimits: () => api<ProviderRateLimitView>('/api/observability/provider-rate-limits'),
  subagentCosts: () => api<SubagentCostView>('/api/observability/subagent-costs'),
  pluginOps: () => api<PluginOpsView>('/api/observability/plugin-ops'),
  savePluginPolicy: (policy: PluginOpsView['policy']) =>
    api<PluginOpsView>('/api/observability/plugin-ops/policy', { method: 'PUT', body: JSON.stringify({ policy }) }),
  restartPlugin: (id: string, mode: 'restart' | 'resume') =>
    api<{ ok: boolean }>(`/api/observability/plugin-ops/${encodeURIComponent(id)}/${mode}`, { method: 'POST' }),
};

export async function downloadCostCsv(groupBy: CostGroupBy): Promise<string> {
  const res = await fetch(`/api/observability/cost-attribution?groupBy=${groupBy}&format=csv`, { headers: authHeaders('GET') });
  if (!res.ok) throw new Error(`成本归因导出失败（HTTP ${res.status}）`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `maharness-cost-${groupBy}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return a.download;
}
