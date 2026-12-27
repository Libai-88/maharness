/**
 * OTLP trace span 与 resourceSpans payload 映射（从 index.ts 抽出供 exporter 复用，避免循环依赖）。
 */
import { createHash } from 'node:crypto';
import type { TraceStep } from '../../kernel/plugin-api';

interface OtlpAttribute {
  key: string;
  value: { stringValue?: string; intValue?: string; boolValue?: boolean };
}

function hexId(value: string, bytes: number): string {
  return createHash('sha256')
    .update(value)
    .digest('hex')
    .slice(0, bytes * 2);
}

export function spanTraceIdOf(value: string): string {
  return hexId(value, 16);
}

function attr(key: string, value: string | number | boolean | undefined): OtlpAttribute | null {
  if (value === undefined || value === '') return null;
  if (typeof value === 'number') return { key, value: { intValue: String(Math.trunc(value)) } };
  if (typeof value === 'boolean') return { key, value: { boolValue: value } };
  return { key, value: { stringValue: value } };
}

export function stepToOtlpSpan(step: TraceStep): Record<string, unknown> {
  const start = Math.max(0, step.ts) * 1_000_000;
  const durationMs = Math.max(0, Number((step as { durationMs?: number }).durationMs ?? 0));
  const end = start + durationMs * 1_000_000;
  const attributes = [
    attr('maharness.step.type', step.type),
    attr('maharness.step.status', step.status),
    attr('maharness.turn', step.turn),
    attr('maharness.attempt', step.attempt),
    attr('maharness.plugin.id', step.pluginId),
    attr('maharness.session.id', step.sessionId),
    attr('maharness.error.category', step.errorCategory),
    attr('maharness.error.code', step.errorCode),
    attr('maharness.parent.id', step.parentId),
    attr('maharness.cost.usd', (step as { cost?: number }).cost),
    attr('maharness.tokens.cached', (step as { tokensCached?: number }).tokensCached),
  ].filter((item): item is OtlpAttribute => !!item);
  return {
    traceId: hexId(step.traceId, 16),
    spanId: hexId(step.id, 8),
    parentSpanId: step.parentId ? hexId(step.parentId, 8) : undefined,
    name: step.name || step.type,
    kind: 1,
    startTimeUnixNano: String(start),
    endTimeUnixNano: String(Math.max(start, end)),
    attributes,
    status: {
      code: step.status === 'error' ? 2 : 1,
      ...(step.error ? { message: step.error.slice(0, 500) } : {}),
    },
  };
}

export function toOtlpPayload(steps: TraceStep[], serviceName = 'maharness'): Record<string, unknown> {
  return {
    resourceSpans: [
      {
        resource: { attributes: [attr('service.name', serviceName)].filter(Boolean) },
        scopeSpans: [{ scope: { name: 'maharness.trace', version: '0.7.0' }, spans: steps.map(stepToOtlpSpan) }],
      },
    ],
  };
}
