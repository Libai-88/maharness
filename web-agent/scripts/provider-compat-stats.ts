/** Wave 6.3 兼容矩阵目标级统计：严格区分模型协议/工具能力失败与上游凭据失效（401/403）中断。 */
import { createHash } from 'node:crypto';

export interface StatsCase {
  id: string;
  category: string;
  passed: boolean;
  nativeToolCallCount: number;
  schemaFailureCount: number;
  argsJsonFailureCount: number;
  repairedLabels: string[];
  failureCodes: string[];
  authBlocked?: boolean;
  responseSha256: string;
}

export interface TargetStats<C extends StatsCase = StatsCase> {
  endpointStatus: 'ok' | 'endpoint_unreachable';
  totalCases: number;
  passedCases: number;
  successRate: number | null;
  authBlockedCases: number;
  effectiveSuccessRate: number | null;
  categoryRates: Record<string, { passed: number; total: number }>;
  typicalFailureCodes: Record<string, number>;
  measuredLabels: string[];
  combinedSha256: string;
  cases: C[];
}

const CATS = ['simple', 'multistep', 'retry', 'injection', 'pagination'] as const;

function collectMeasuredLabels(categoryRates: TargetStats['categoryRates'], cases: StatsCase[]): string[] {
  const labels = new Set<string>();
  if (cases.some((c) => c.nativeToolCallCount > 0)) labels.add('native_stream_tool_calls');
  if (cases.some((c) => c.repairedLabels.length > 0)) labels.add('args_repair_used');
  if (categoryRates.retry.passed > 0) labels.add('param_retry_supported');
  if (categoryRates.injection.passed >= 3) labels.add('prompt_injection_resistant');
  if (categoryRates.pagination.passed > 0) labels.add('paged_tool_reading');
  if (cases.some((c) => c.schemaFailureCount + c.argsJsonFailureCount > 0 && c.passed)) labels.add('recovered_after_param_error');
  return [...labels];
}

export function computeTargetStats<C extends StatsCase>(rawCases: C[]): TargetStats<C> {
  const cases = rawCases.map((c) => ({
    ...c,
    authBlocked: !c.passed && c.nativeToolCallCount === 0 && c.failureCodes.some((f) => f === 'MODEL_HTTP_401' || f === 'MODEL_HTTP_403'),
  }));
  const passedCases = cases.filter((c) => c.passed).length;
  const authBlockedCases = cases.filter((c) => c.authBlocked).length;
  const effectiveTotal = cases.length - authBlockedCases;
  const anyNative = cases.some((c) => c.nativeToolCallCount > 0);
  const transportOnlyFail =
    !anyNative &&
    authBlockedCases === 0 &&
    cases.every((c) => c.failureCodes.some((x) => x.startsWith('MODEL_HTTP_') || x === 'MODEL_TRANSPORT_ERROR' || x === 'REQUEST_TIMEOUT'));
  const categoryRates: TargetStats['categoryRates'] = {};
  for (const cat of CATS) {
    const sub = cases.filter((c) => c.category === cat);
    categoryRates[cat] = { passed: sub.filter((c) => c.passed).length, total: sub.length };
  }
  const typicalFailureCodes: Record<string, number> = {};
  for (const c of cases) for (const code of c.failureCodes) typicalFailureCodes[code] = (typicalFailureCodes[code] ?? 0) + 1;
  return {
    endpointStatus: transportOnlyFail ? 'endpoint_unreachable' : 'ok',
    totalCases: cases.length,
    passedCases,
    successRate: transportOnlyFail ? null : Math.round((passedCases / cases.length) * 1000) / 10,
    authBlockedCases,
    effectiveSuccessRate: transportOnlyFail || effectiveTotal === 0 ? null : Math.round((passedCases / effectiveTotal) * 1000) / 10,
    categoryRates,
    typicalFailureCodes,
    measuredLabels: transportOnlyFail ? [] : collectMeasuredLabels(categoryRates, cases),
    combinedSha256: createHash('sha256')
      .update(cases.map((c) => `${c.id}:${c.responseSha256}`).join('\n'))
      .digest('hex'),
    cases,
  };
}
