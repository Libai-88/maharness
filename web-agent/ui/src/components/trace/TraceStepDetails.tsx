import { TraceCollapsibleContent } from '@/components/ui/trace';
import type { TraceStep } from '../../types';

function toolNote(step: TraceStep): string {
  let note = `工具版本：${step.toolVersion}`;
  if (step.sideEffect) note += ` · 声明副作用：${step.sideEffect}`;
  if (step.sideEffectOutcome) note += ` · 执行结果：${step.sideEffectOutcome}`;
  return note;
}

function cacheNote(step: TraceStep): string {
  const hit = step.cacheFeedback === 'reported' ? `命中 ${step.tokensCached ?? 0} tokens` : '供应商无缓存反馈';
  const write = step.cacheWrite ? ` · 写入 ${step.cacheWrite} tokens` : '';
  const saved = step.cacheNetSaved !== undefined ? ` · 净省 $${step.cacheNetSaved.toFixed(4)}` : '';
  const epoch = step.cacheEpoch ? ` · 前缀代 ${step.cacheEpoch}` : '';
  const reason = step.cacheChangeReason ? `（${step.cacheChangeReason}）` : '';
  return `缓存：${hit}${write}${saved}${epoch}${reason}`;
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
      {step.cacheFeedback && <span className="rt-detail-cache">{cacheNote(step)}</span>}
      {step.inputSummary && <span>来源：{step.inputSummary}</span>}
      {step.toolVersion && <span>{toolNote(step)}</span>}
      {step.outputSummary && <span>{step.outputSummary}</span>}
      {step.error && <span className="rt-detail-err">{step.error}</span>}
    </TraceCollapsibleContent>
  );
}
