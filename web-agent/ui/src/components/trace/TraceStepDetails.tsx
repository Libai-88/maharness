import { TraceCollapsibleContent } from '@/components/ui/trace';
import type { TraceStep } from '../../types';

function toolNote(step: TraceStep): string {
  let note = `工具版本：${step.toolVersion}`;
  if (step.sideEffect) note += ` · 声明副作用：${step.sideEffect}`;
  if (step.sideEffectOutcome) note += ` · 执行结果：${step.sideEffectOutcome}`;
  return note;
}

/** 展开附笺：逐字保留旧实现里详情区块的每一行文案，只换排版 */
export default function TraceStepDetails({ step }: { step: TraceStep }) {
  const tokens = step.tokensIn || step.tokensOut || step.cost;
  return (
    <TraceCollapsibleContent className="flex flex-col gap-1">
      {tokens && (
        <span className="rt-detail-num">
          ↑{step.tokensIn ?? 0} ↓{step.tokensOut ?? 0}
          {step.cost ? ` · $${step.cost.toFixed(4)}` : ''}
        </span>
      )}
      {step.inputSummary && <span>来源：{step.inputSummary}</span>}
      {step.toolVersion && <span>{toolNote(step)}</span>}
      {step.outputSummary && <span>{step.outputSummary}</span>}
      {step.error && <span className="rt-detail-err">{step.error}</span>}
    </TraceCollapsibleContent>
  );
}
