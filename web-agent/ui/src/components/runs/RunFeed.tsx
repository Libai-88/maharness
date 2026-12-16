import type { Material } from '../../material-api';
import type { RunInfo } from '../../run-api';
import RunTicket from './RunTicket';
import type { LedgerItem } from './useRunsView';

interface Props {
  runs: RunInfo[];
  items: LedgerItem[];
  selectedId?: string;
  onSession: (id: string) => void;
  onInspect: (run: RunInfo) => void;
  onOpen: (material: Material) => void;
  onRefresh: () => void;
}

export default function RunFeed({ runs, items, selectedId, onSession, onInspect, onOpen, onRefresh }: Props) {
  return (
    <section className="runs-feed" aria-labelledby="runs-feed-title">
      <div className="runs-feed-head">
        <div>
          <h2 id="runs-feed-title" className="runs-feed-title">
            运行流水
          </h2>
          <p className="runs-feed-desc">按时间落单；点「诊断与子任务」放上检视台。</p>
        </div>
        <span className="runs-feed-count">{runs.length} 张凭单</span>
      </div>
      <div className="runs-feed-list">
        {runs.map((run, index) => (
          <RunTicket
            key={run.id}
            run={run}
            index={index}
            items={items}
            selected={selectedId === run.id}
            onSession={onSession}
            onInspect={onInspect}
            onOpen={onOpen}
            onRefresh={onRefresh}
          />
        ))}
      </div>
    </section>
  );
}
