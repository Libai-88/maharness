import type { CSSProperties } from 'react';
import { m } from 'motion/react';
import { pushIn } from '../../motion/tokens';
import { Trace, TraceCollapsible, TraceCollapsibleTrigger } from '@/components/ui/trace';
import type { TraceStep as TraceStepModel } from '../../types';
import { typeMeta } from './trace-format';
import { stepElapsed, traceScale } from './trace-metrics';
import { hasStepDetails } from './trace-tree';
import TraceStepDetails from './TraceStepDetails';
import TraceStepLine from './TraceStepLine';

interface Props {
  step: TraceStepModel;
  depth: number;
  collapsed: boolean;
  hasChildren: boolean;
  onToggle: () => void;
  now: number;
  maxMs: number;
  fresh?: boolean;
}

/** ⑤ 步骤行：节点钉在走纸边，行底是耗时刻度，展开是附笺 */
export default function TraceStep({ step, depth, collapsed, hasChildren, onToggle, now, maxMs, fresh = false }: Props) {
  const meta = typeMeta(step.type);
  const expandable = hasChildren || hasStepDetails(step);
  const elapsed = stepElapsed(step, now);
  const share = traceScale(elapsed, maxMs);
  const line = <TraceStepLine step={step} depth={depth} elapsed={elapsed} />;
  const tick =
    share > 0 ? (
      <span className="rt-tick" aria-hidden="true">
        <i style={{ width: `${share * 100}%` }} />
      </span>
    ) : null;

  return (
    <m.div
      className="min-w-0"
      data-motion="trace-step-enter"
      data-motion-fresh={fresh ? 'true' : 'false'}
      variants={pushIn}
      initial={fresh ? 'hidden' : false}
      animate="visible"
    >
      <Trace
        data-testid="trace-step"
        data-status={step.status}
        data-depth={depth}
        data-tone={meta.tone}
        className="rt-step"
        style={{ '--rt-depth': depth } as CSSProperties}
      >
        <i className="rt-node" aria-hidden="true" />
        {expandable ? (
          <TraceCollapsible
            open={!collapsed}
            onOpenChange={(open) => {
              if (open === collapsed) onToggle();
            }}
          >
            <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
            {tick}
            <TraceStepDetails step={step} />
          </TraceCollapsible>
        ) : (
          <>
            {line}
            {tick}
          </>
        )}
      </Trace>
    </m.div>
  );
}
