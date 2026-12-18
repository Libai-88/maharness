import { Check as IconCheck } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { TraceDescription, TraceLine, TraceTitle } from '@/components/ui/trace';
import type { TraceStep } from '../../types';
import { fmtMs, stepTitle, typeMeta } from './trace-format';

interface Props {
  step: TraceStep;
  depth: number;
  elapsed?: number;
}

/** 步骤行的一行：类型字标 → 标题 → 尾标 → 时长（颜色由外层 `.rt-step[data-tone]` 决定） */
export default function TraceStepLine({ step, depth, elapsed }: Props) {
  const meta = typeMeta(step.type);
  const running = step.status === 'running';
  const failed = step.status === 'error';
  return (
    <TraceLine status={running ? 'running' : failed ? 'error' : undefined} className="w-full">
      <span className="rt-type">{meta.label}</span>
      <TraceTitle title={step.name}>{stepTitle(step)}</TraceTitle>
      {step.traceId && depth > 0 && <span className="rt-mini">子任务</span>}
      {running && <Spinner className="size-3" />}
      {step.cacheLayer && (
        <span className="rt-mini" data-kind="cache">
          L{step.cacheLayer}
          <IconCheck size={9} />
        </span>
      )}
      <TraceDescription className="ml-auto">{fmtMs(elapsed)}</TraceDescription>
    </TraceLine>
  );
}
