import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { activeRun, type RunInfo } from '../../run-api';

export default function RunLedgerHeader({ runs, onRefresh }: { runs: RunInfo[]; onRefresh: () => void }) {
  const topRuns = runs.filter((run) => !run.parentId);
  const active = topRuns.filter(activeRun).length;
  const attention = topRuns.filter((run) => run.status === 'failed' || run.status === 'interrupted').length;
  return (
    <header className="runs-masthead">
      <div className="runs-masthead-row">
        <div className="runs-masthead-copy">
          <p className="runs-eyebrow" aria-hidden="true">
            运行检修台
          </p>
          <h1 className="runs-title">运行记录</h1>
          <p className="runs-lede">运行、验收与复盘，都留在同一张检修台上。</p>
        </div>
        <div className="runs-sync">
          <span className="runs-sync-note">每 3 秒自动同步</span>
          <Button variant="outline" size="sm" className="runs-refresh" onClick={onRefresh}>
            <RefreshCw data-icon="inline-start" />
            刷新
          </Button>
        </div>
      </div>
      {topRuns.length > 0 && (
        <dl className="runs-readouts" aria-label="运行读数">
          <div className="runs-readout">
            <dt>共</dt>
            <dd>
              <b>{topRuns.length}</b>
              <span>条</span>
            </dd>
          </div>
          <div className="runs-readout">
            <dt>进行中</dt>
            <dd>
              <b>{active}</b>
            </dd>
          </div>
          <div className="runs-readout" data-attention={attention > 0 ? 'true' : 'false'}>
            <dt>需关注</dt>
            <dd>
              <b>{attention}</b>
            </dd>
          </div>
        </dl>
      )}
    </header>
  );
}
