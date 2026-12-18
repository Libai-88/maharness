import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

interface Props {
  clearing: boolean;
  onClear: () => void;
}

export default function StatsHeader({ clearing, onClear }: Props) {
  return (
    <header className="stats-masthead">
      <div className="stats-masthead-row">
        <div className="stats-masthead-copy">
          <p className="stats-eyebrow" aria-hidden="true">
            观测 · 算力账房
          </p>
          <h1 className="stats-title">缓存与成本</h1>
          <p className="stats-lede">三层缓存、调用消耗与上下文质量。</p>
        </div>
        <div className="stats-actions">
          <span className="stats-update">每 5 秒更新</span>
          <div className="stats-clear-group">
            <Button variant="outline" size="sm" className="stats-clear-btn" disabled={clearing} onClick={onClear}>
              {clearing && <Spinner className="size-3.5" aria-hidden="true" />}
              {clearing ? '清理中…' : '清理本租户缓存'}
            </Button>
            <span className="stats-clear-note">仅清 L1 / L2</span>
          </div>
        </div>
      </div>
    </header>
  );
}
