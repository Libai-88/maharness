/**
 * OTel 采样策略（对齐 OpenTelemetry Sampler 规范命名）。
 * parentbased_traceidratio 采用 traceId 高 32 位确定性分桶：同一 trace 的所有 span 判定一致，
 * 避免父子 span 采样分裂导致轨迹断裂。
 */

export type OtelSamplingMode = 'off' | 'always_on' | 'always_off' | 'parentbased_traceidratio';

const MODES: readonly OtelSamplingMode[] = ['off', 'always_on', 'always_off', 'parentbased_traceidratio'];

export function normalizeOtelSampling(rawMode: unknown, rawRatio: unknown): { mode: OtelSamplingMode; ratio: number } {
  const mode = MODES.find((m) => m === rawMode) ?? 'parentbased_traceidratio';
  const num = typeof rawRatio === 'number' ? rawRatio : Number(rawRatio);
  const ratio = Number.isFinite(num) ? Math.min(1, Math.max(0, num)) : 1;
  return { mode, ratio };
}

/** 根据 OTel 规范化 traceId（32 位 hex）做采样判定；ratio=0 全部不采，ratio=1 全部采样。 */
export function shouldSampleSpan(traceIdHex: string, sampling: { mode: OtelSamplingMode; ratio: number }): boolean {
  if (sampling.mode === 'off' || sampling.mode === 'always_off') return false;
  if (sampling.mode === 'always_on') return true;
  if (sampling.ratio <= 0) return false;
  if (sampling.ratio >= 1) return true;
  const hex = traceIdHex.replace(/-/g, '').padEnd(32, '0').slice(0, 8);
  const bucket = parseInt(hex, 16);
  if (!Number.isFinite(bucket)) return true;
  return bucket / 0x1_0000_0000 < sampling.ratio;
}
