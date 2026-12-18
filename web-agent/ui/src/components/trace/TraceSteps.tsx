import type { FlatStep } from './trace-tree';
import TraceStep from './TraceStep';

interface Props {
  rows: FlatStep[];
  collapsed: Record<string, boolean>;
  now: number;
  maxMs: number;
  onToggle: (id: string) => void;
}

/** 摊平后的步骤列表（根倒序、子级倒序、孤儿 depth=1，全量渲染不虚拟化） */
export default function TraceSteps({ rows, collapsed, now, maxMs, onToggle }: Props) {
  return (
    <div className="rt-list">
      {rows.map((row) => (
        <TraceStep
          key={row.key}
          step={row.step}
          depth={row.depth}
          collapsed={!!collapsed[row.step.id]}
          hasChildren={row.hasChildren}
          now={now}
          maxMs={maxMs}
          onToggle={() => onToggle(row.step.id)}
        />
      ))}
    </div>
  );
}
