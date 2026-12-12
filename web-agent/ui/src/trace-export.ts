import type { TraceStep } from './types';

/** Trace 导出的纯内容构造，和浏览器下载动作分开，便于单测覆盖 JSONL 语义。 */
export function buildTraceJsonl(steps: TraceStep[]): string {
  return steps.map((step) => JSON.stringify(step)).join('\n');
}
