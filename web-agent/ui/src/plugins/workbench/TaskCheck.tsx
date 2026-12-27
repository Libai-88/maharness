/** 工作台任务完成/多选复选框，含前置依赖阻塞态。 */
import type { Task } from '../../../../plugins/workbench/model';
import { toggleTask } from '../../../../plugins/workbench/model';
import { liveBlockers } from '../../../../plugins/workbench/dependencies';
import { Checkbox } from '@/components/ui/checkbox';
import { useWorkbench } from './shared';

export function TaskCheck({
  task,
  tasks,
  selected,
  select,
}: {
  task: Task;
  tasks: Task[];
  selected?: boolean;
  select?: (checked: boolean) => void;
}) {
  const { store, L } = useWorkbench();
  const choosing = !!select;
  const blockers = liveBlockers(task, tasks);
  const blocked = !task.done && blockers.length > 0;
  const reason = blocked ? `${L('等待前置任务', 'Blocked by')}: ${blockers.map((item) => item.title).join(' · ')}` : undefined;
  const onCheckedChange = (checked: boolean) => {
    if (choosing) select(!!checked);
    else store.commit((draft) => toggleTask(draft, task.id));
  };
  return (
    <Checkbox
      className="wb-task-check"
      checked={choosing ? selected : task.done}
      disabled={!choosing && blocked}
      title={!choosing && blocked ? reason : undefined}
      aria-label={`${choosing ? L('选择', 'Select') : blocked ? L('已阻塞', 'Blocked') : L('完成', 'Complete')} ${task.title}`}
      onCheckedChange={onCheckedChange}
    />
  );
}
