import type { FlatStep } from './trace-tree';
import TraceStep from './TraceStep';

interface Props {
  rows: FlatStep[];
  collapsed: Record<string, boolean>;
  now: number;
  maxMs: number;
  onToggle: (id: string) => void;
  freshIds?: ReadonlySet<string>;
}

/** 摊平后的步骤列表（根倒序、子级倒序、孤儿 depth=1，全量渲染不虚拟化） */
export default function TraceSteps({ rows, collapsed, now, maxMs, onToggle, freshIds }: Props) {
  // 一次涌入太多（切换运行/恢复历史）不逐条演出。
  const allowFresh = (freshIds?.size ?? 0) <= 3;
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
          fresh={allowFresh && !!freshIds?.has(row.step.id)}
          onToggle={() => onToggle(row.step.id)}
        />
      ))}
    </div>
  );
}
