import type { TraceStep } from '../../types';
import { toolDisplayName } from '../../voice';

export type TraceTone = 'llm' | 'tool' | 'cache' | 'user' | 'sys';

export interface TypeMeta {
  label: string;
  tone: TraceTone;
}

/** 步骤类型 → 类型字标与语义色组（与旧 Badge 文案逐字一致） */
export const TYPE_META: Record<string, TypeMeta> = {
  llm_call: { label: 'LLM', tone: 'llm' },
  tool_call: { label: 'TOOL', tone: 'tool' },
  cache_hit: { label: 'CACHE', tone: 'cache' },
  user_msg: { label: 'USER', tone: 'user' },
  system: { label: 'SYS', tone: 'sys' },
};

export function typeMeta(type: string): TypeMeta {
  return TYPE_META[type] ?? { label: type.toUpperCase(), tone: 'sys' };
}

const STEP_NAMES: Record<string, string> = {
  'model-route': '挑了条更合适的线路',
  failover: '换备用线路',
  'thinking-strip': '剥掉混进正文的思考',
  'narration-fix': '纠正“把调用写成了文字”',
  'cost-breaker': '成本熔断',
  上下文截断: '上下文截断',
  上下文压缩: '上下文压缩',
  'policy-allow': '规则放行',
  approval: '等你点头',
};

export function stepTitle(step: TraceStep): string {
  if (step.type === 'tool_call' && step.name) return toolDisplayName(step.name);
  if (step.name && STEP_NAMES[step.name]) return STEP_NAMES[step.name];
  return step.name ?? '步骤';
}

export function fmtMs(ms?: number): string {
  if (ms === undefined) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

/** 千分位数字（固定 en-US，保证单测与任意 locale 一致） */
export function fmtCount(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}
