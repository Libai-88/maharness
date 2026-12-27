import { Check, Trash2 } from 'lucide-react';
import type { Project, Task } from '../../../../plugins/workbench/model';
import { countBlockedSelected } from '../../../../plugins/workbench/dependencies';
import { Choice, useWorkbench } from './shared';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

function BatchSelectAll({ list, ids, setSelected }: { list: Task[]; ids: string[]; setSelected: (ids: string[]) => void }) {
  const { L } = useWorkbench();
  return (
    <div className="wb-batch-check">
      <Checkbox
        aria-label={L('全选当前列表', 'Select visible tasks')}
        checked={!!list.length && list.every((task) => ids.includes(task.id))}
        onCheckedChange={(checked) => setSelected(checked ? list.map((task) => task.id) : [])}
      />
      <span>{L('全选当前列表', 'Select visible')}</span>
    </div>
  );
}

function BatchChoices({
  ids,
  projects,
  batchDate,
  setBatchDate,
  updateBatch,
}: {
  ids: string[];
  projects: Project[];
  batchDate: string;
  setBatchDate: (value: string) => void;
  updateBatch: (patch: Partial<Task>) => void;
}) {
  const { L } = useWorkbench();
  return (
    <>
      <Choice
        disabled={!ids.length}
        label={L('批量优先级', 'Batch priority')}
        value=""
        onChange={(prio) => updateBatch({ prio: Number(prio) })}
        options={[['', L('设置优先级', 'Set priority')], ...[1, 2, 3, 4].map((prio) => [String(prio), 'P' + prio] as [string, string])]}
      />
      <Choice
        disabled={!ids.length}
        label={L('批量项目', 'Batch project')}
        value="select"
        onChange={(pid) => updateBatch({ pid })}
        options={[
          ['select', L('设置项目', 'Set project')],
          ['', L('未关联', 'Unlinked')],
          ...projects.map((p) => [p.id, p.name] as [string, string]),
        ]}
      />
      <Input
        type="date"
        aria-label={L('批量日期', 'Batch due date')}
        value={batchDate}
        onChange={(event) => setBatchDate(event.target.value)}
      />
    </>
  );
}

function BatchActions({
  ids,
  batchDate,
  blockedCount,
  updateBatch,
  setSelected,
}: {
  ids: string[];
  batchDate: string;
  blockedCount: number;
  updateBatch: (patch: Partial<Task>) => void;
  setSelected: (ids: string[]) => void;
}) {
  const { L, remove } = useWorkbench();
  return (
    <div className="wb-batch-actions">
      <Button variant="outline" size="sm" disabled={!ids.length} onClick={() => updateBatch({ due: batchDate })}>
        {L('设置日期', 'Set date')}
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!ids.length || blockedCount > 0}
        title={
          blockedCount > 0
            ? L(`有 ${blockedCount} 个任务仍有未完成前置任务`, `${blockedCount} tasks are blocked by open dependencies`)
            : undefined
        }
        onClick={() => updateBatch({ done: true, doneAt: Date.now() })}
      >
        <Check data-icon="inline-start" aria-hidden />
        {blockedCount > 0 ? L('存在阻塞', 'Blocked') : L('完成', 'Complete')}
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!ids.length}
        onClick={() => {
          remove('task', ids);
          setSelected([]);
        }}
      >
        <Trash2 data-icon="inline-start" aria-hidden />
        {L('删除', 'Delete')}
      </Button>
    </div>
  );
}

export function BatchDock({
  ids,
  list,
  batchDate,
  setBatchDate,
  updateBatch,
  setSelected,
}: {
  ids: string[];
  list: Task[];
  batchDate: string;
  setBatchDate: (value: string) => void;
  updateBatch: (patch: Partial<Task>) => void;
  setSelected: (ids: string[]) => void;
}) {
  const { data, L } = useWorkbench();
  const blockedCount = countBlockedSelected(data.tasks, ids);
  return (
    <section className="wb-batch-dock" aria-label={L('批量更新任务', 'Update selected tasks')}>
      <header className="wb-batch-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            {L('已选择', 'Selected')} {ids.length}
          </h3>
          <p className="wb-panel-desc">{L('批量更新任务', 'Update selected tasks')}</p>
        </div>
        <BatchSelectAll list={list} ids={ids} setSelected={setSelected} />
      </header>
      <div className="wb-batch-grid">
        <BatchChoices ids={ids} projects={data.projects} batchDate={batchDate} setBatchDate={setBatchDate} updateBatch={updateBatch} />
      </div>
      <BatchActions ids={ids} batchDate={batchDate} blockedCount={blockedCount} updateBatch={updateBatch} setSelected={setSelected} />
    </section>
  );
}
