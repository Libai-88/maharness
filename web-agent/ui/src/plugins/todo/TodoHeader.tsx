import { ExternalLink, History, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function TodoHeader({
  overview,
  loaded,
  stats,
  onRefresh,
  onHistory,
}: {
  overview: boolean;
  loaded: boolean;
  stats: { label: string; value: number }[];
  onRefresh: () => void;
  onHistory: () => void;
}) {
  return (
    <header className="todo-head">
      <div className="todo-head-top">
        <div className="todo-head-title">
          <p className="todo-eyebrow" aria-hidden="true">
            {overview ? '待办手账 · 速览' : '待办手账'}
          </p>
          <h1>{overview ? '工作台' : '待办'}</h1>
          <p className="todo-lede">把想做的事记下来，也可以交给模型去执行。</p>
        </div>
        <div className="todo-head-actions">
          <Button variant="outline" size="sm" className="todo-head-btn" onClick={onRefresh}>
            <RefreshCw data-icon="inline-start" aria-hidden="true" />
            刷新
          </Button>
          {overview ? (
            <Button variant="outline" size="sm" className="todo-head-btn" onClick={() => (location.href = '/workbench.html')}>
              <ExternalLink data-icon="inline-start" aria-hidden="true" />
              完整工作台
            </Button>
          ) : (
            <Button variant="outline" size="sm" className="todo-head-btn" onClick={onHistory}>
              <History data-icon="inline-start" aria-hidden="true" />
              历史清单
            </Button>
          )}
        </div>
      </div>
      <dl className="todo-stats" aria-label={overview ? '工作台读数' : '待办读数'}>
        {stats.map((stat) => (
          <div key={stat.label} className="todo-stat">
            <dt>{stat.label}</dt>
            <dd>{loaded ? stat.value : '—'}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}
