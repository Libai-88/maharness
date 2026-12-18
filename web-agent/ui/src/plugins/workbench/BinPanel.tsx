import { Trash2, Undo2 } from 'lucide-react';
import { restoreRecord, type WorkbenchState } from '../../../../plugins/workbench/model';
import { NoItems, useWorkbench } from './shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

function BinRow({ entry, onRestore }: { entry: WorkbenchState['bin'][number]; onRestore: () => void }) {
  const { L } = useWorkbench();
  const kind = entry.kind === 'task' ? L('任务', 'Task') : entry.kind === 'note' ? L('灵感', 'Note') : L('项目', 'Project');
  const title = String(entry.rec.title || entry.rec.name || entry.rec.text || entry.id).slice(0, 160);
  return (
    <article className="wb-bin-row">
      <div className="wb-bin-copy">
        <p className="wb-bin-title">{title}</p>
        <p className="wb-bin-meta">
          {new Date(entry.at).toLocaleString()} · {kind}
        </p>
      </div>
      <Button variant="outline" size="sm" onClick={onRestore}>
        <Undo2 data-icon="inline-start" aria-hidden />
        {L('恢复', 'Restore')}
      </Button>
    </article>
  );
}

export function RecycleBinPanel() {
  const { data, store, L, confirm } = useWorkbench();
  return (
    <section className="wb-panel wb-bin-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              04
            </span>{' '}
            {L('回收站', 'Recycle bin')}
          </h3>
          <p className="wb-panel-desc">{L('保留 30 天，最多 200 条。', 'Up to 200 records, kept for 30 days.')}</p>
        </div>
        <Badge variant="secondary">{data.bin.length}</Badge>
      </header>
      <div className="wb-panel-body wb-bin-body">
        {data.bin.map((entry) => (
          <BinRow key={entry.id} entry={entry} onRestore={() => store.commit((draft) => restoreRecord(draft, entry.id))} />
        ))}
        {!data.bin.length && <NoItems />}
      </div>
      <footer className="wb-panel-foot">
        <Button
          variant="outline"
          disabled={!data.bin.length}
          onClick={() =>
            confirm(
              L('清空回收站？', 'Empty recycle bin?'),
              () =>
                store.commit((draft) => {
                  draft.bin = [];
                }, false),
              L('回收站中的记录将永久移除。', 'Records in the recycle bin will be permanently removed.'),
            )
          }
        >
          <Trash2 data-icon="inline-start" aria-hidden />
          {L('清空回收站', 'Empty recycle bin')}
        </Button>
      </footer>
    </section>
  );
}
