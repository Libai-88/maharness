import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Download as IconDownload, RefreshCw as IconRefresh } from 'lucide-react';

interface Props {
  count: number;
  showCount: boolean;
  runningCount: number;
  canExport: boolean;
  onRefresh: () => void;
  onExport: () => void;
}

/** ① 标题条：`运行轨迹 · 9 条 · ◉ 1 步在做 · [刷新] [导出 JSONL]` */
export default function TraceHead({ count, showCount, runningCount, canExport, onRefresh, onExport }: Props) {
  return (
    <div className="rt-head">
      <div className="rt-head-lead">
        <span className="rt-title">运行轨迹</span>
        {showCount && <span className="rt-count">{count} 条</span>}
        {runningCount > 0 && (
          <span className="rt-run">
            <Spinner className="rt-spin" />
            {runningCount} 步在做
          </span>
        )}
      </div>
      <div className="rt-actions">
        <Button variant="ghost" size="icon-xs" className="rt-iconbtn" title="刷新" aria-label="刷新" onClick={onRefresh}>
          <IconRefresh size={13} />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          className="rt-iconbtn"
          title="导出 JSONL"
          aria-label="导出 JSONL"
          onClick={onExport}
          disabled={!canExport}
        >
          <IconDownload size={13} />
        </Button>
      </div>
    </div>
  );
}
