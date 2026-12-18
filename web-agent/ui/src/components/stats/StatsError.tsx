import { Button } from '@/components/ui/button';

interface Props {
  error: string;
  hasStats: boolean;
  onRetry: () => void;
}

/** 首次加载失败给一张可重试的账页错误卡；已有读数时只挂一条细状态栏，保留旧账。 */
export default function StatsError({ error, hasStats, onRetry }: Props) {
  if (hasStats) {
    return (
      <div className="stats-stale" role="status">
        <span className="stats-stale-mark" aria-hidden="true">
          !
        </span>
        <span className="stats-stale-title">统计加载失败 · 正在显示上次读数</span>
        <span className="stats-stale-detail">{error}</span>
        <button type="button" className="stats-inline-retry" onClick={onRetry}>
          立即重试
        </button>
      </div>
    );
  }

  return (
    <section className="stats-panel stats-error-card" role="alert">
      <span className="stats-error-mark" aria-hidden="true">
        !
      </span>
      <div className="stats-error-copy">
        <h2 className="stats-error-title">统计加载失败</h2>
        <p className="stats-error-detail">{error}</p>
      </div>
      <Button variant="outline" size="sm" className="stats-retry-btn" onClick={onRetry}>
        重试
      </Button>
    </section>
  );
}
