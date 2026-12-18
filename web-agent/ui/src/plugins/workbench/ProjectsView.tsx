import { useState } from 'react';
import { FolderOpen, Plus, Search, Trash2 } from 'lucide-react';
import type { Project, Task } from '../../../../plugins/workbench/model';
import type { Localize } from './shared';
import { Choice, NoItems, useWorkbench } from './shared';
import { TaskRow } from './TaskRow';
import { projectProgress } from './workbench-utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Progress } from '@/components/ui/progress';

const statusLabel = (status: string, L: Localize) =>
  status === 'blocked' ? L('受阻', 'Blocked') : status === 'done' ? L('已完成', 'Done') : L('进行中', 'Active');

function ProjectsToolbar({
  query,
  setQuery,
  status,
  setStatus,
  onNew,
}: {
  query: string;
  setQuery: (value: string) => void;
  status: string;
  setStatus: (value: string) => void;
  onNew: () => void;
}) {
  const { L } = useWorkbench();
  return (
    <div className="wb-projects-bar">
      <InputGroup className="wb-search-field wb-projects-search">
        <InputGroupAddon>
          <Search aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={L('搜索项目', 'Search projects')}
          placeholder={L('搜索项目…', 'Search projects…')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </InputGroup>
      <div className="wb-projects-status">
        <Choice
          label={L('项目状态筛选', 'Project status filter')}
          value={status}
          onChange={setStatus}
          options={[
            ['all', L('全部状态', 'All statuses')],
            ['active', L('进行中', 'Active')],
            ['blocked', L('受阻', 'Blocked')],
            ['done', L('已完成', 'Done')],
          ]}
        />
      </div>
      <Button className="wb-primary-action" onClick={onNew}>
        <Plus data-icon="inline-start" aria-hidden />
        {L('新建项目', 'New project')}
      </Button>
    </div>
  );
}

function ProjectTally() {
  const { data, L } = useWorkbench();
  const counts = [
    [L('进行中', 'Active'), data.projects.filter((p) => p.status === 'active').length],
    [L('受阻', 'Blocked'), data.projects.filter((p) => p.status === 'blocked').length],
    [L('已完成', 'Done'), data.projects.filter((p) => p.status === 'done').length],
  ] as [string, number][];
  return (
    <div className="wb-projects-tally" aria-hidden>
      <span className="wb-projects-tally-label">{L('档案索引', 'FILE INDEX')}</span>
      {counts.map(([label, count]) => (
        <span className="wb-projects-tally-item" key={label}>
          {label}
          <b className="wb-mono">{count}</b>
        </span>
      ))}
    </div>
  );
}

function ProjectHead({ project, L, onOpen, onDelete }: { project: Project; L: Localize; onOpen: () => void; onDelete: () => void }) {
  return (
    <header className="wb-project-head">
      <div className="wb-project-heading">
        <span className="wb-project-tab" aria-hidden>
          <FolderOpen />
        </span>
        <div className="wb-project-title-block">
          <h3 className="wb-project-name">
            <Button variant="ghost" className="wb-project-open" onClick={onOpen}>
              {project.name}
            </Button>
          </h3>
          <p className="wb-project-stage">{project.stage || L('尚未设置阶段', 'No stage set')}</p>
        </div>
      </div>
      <Badge variant={project.status === 'blocked' ? 'destructive' : 'outline'} className="wb-project-status">
        {statusLabel(project.status, L)}
      </Badge>
      <Button
        variant="ghost"
        size="icon-xs"
        className="wb-project-delete"
        aria-label={`${L('删除项目', 'Delete project')} ${project.name}`}
        onClick={onDelete}
      >
        <Trash2 aria-hidden />
      </Button>
    </header>
  );
}

function ProjectFacts({ project, tasks, L, onStatus }: { project: Project; tasks: Task[]; L: Localize; onStatus: (next: string) => void }) {
  const progress = projectProgress(tasks, project.id);
  return (
    <div className="wb-project-facts">
      <div className="wb-project-status-field">
        <Choice
          value={project.status}
          label={`${project.name} ${L('状态', 'status')}`}
          onChange={onStatus}
          options={[
            ['active', L('进行中', 'Active')],
            ['blocked', L('受阻', 'Blocked')],
            ['done', L('已完成', 'Done')],
          ]}
        />
      </div>
      {project.next && (
        <p className="wb-project-next">
          {L('下一步：', 'Next: ')}
          {project.next}
        </p>
      )}
      {project.blocker && (
        <div className="wb-project-blocker">
          <p className="wb-project-field-label">{L('阻塞原因', 'Blocker')}</p>
          <p className="wb-project-blocker-text">{project.blocker}</p>
        </div>
      )}
      <div className="wb-project-progress">
        <div className="wb-project-progress-top">
          <span>{L('任务进度', 'Task progress')}</span>
          <span className="wb-mono">
            {progress.done}/{progress.total}
          </span>
        </div>
        <Progress aria-label={L('任务进度', 'Task progress')} value={progress.percent} />
      </div>
    </div>
  );
}

function ProjectLinked({ tasks, L }: { tasks: Task[]; L: Localize }) {
  return (
    <Collapsible className="wb-project-linked-wrap">
      <CollapsibleTrigger asChild>
        <Button variant="outline" size="sm" className="wb-project-linked">
          {L('关联任务', 'Linked tasks')} · {tasks.length}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="wb-project-tasks">
        {!!tasks.length && (
          <div className="wb-task-list">
            {tasks.map((task) => (
              <TaskRow key={task.id} task={task} />
            ))}
          </div>
        )}
        {!tasks.length && <NoItems />}
      </CollapsibleContent>
    </Collapsible>
  );
}

function ProjectCard({ project, tasks }: { project: Project; tasks: Task[] }) {
  const { store, L, edit, remove } = useWorkbench();
  const setStatus = (next: string) =>
    store.commit((draft) => {
      const item = draft.projects.find((p) => p.id === project.id);
      if (item) {
        item.status = next;
        item.updatedAt = Date.now();
        item._s = false;
      }
    });
  return (
    <article className="wb-project-card" data-status={project.status}>
      <ProjectHead
        project={project}
        L={L}
        onOpen={() => edit({ kind: 'proj', id: project.id })}
        onDelete={() => remove('proj', [project.id])}
      />
      <ProjectFacts project={project} tasks={tasks} L={L} onStatus={setStatus} />
      <ProjectLinked tasks={tasks} L={L} />
    </article>
  );
}

export function Projects() {
  const { data, edit } = useWorkbench();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const projects = data.projects.filter(
    (project) =>
      (status === 'all' || project.status === status) &&
      `${project.name} ${project.stage} ${project.next} ${project.blocker}`.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <div className="wb-projects">
      <ProjectsToolbar query={query} setQuery={setQuery} status={status} setStatus={setStatus} onNew={() => edit({ kind: 'proj' })} />
      <ProjectTally />
      {projects.length ? (
        <div className="wb-projects-grid">
          {projects.map((project) => (
            <ProjectCard key={project.id} project={project} tasks={data.tasks.filter((task) => task.pid === project.id)} />
          ))}
        </div>
      ) : (
        <div className="wb-panel wb-empty-panel">
          <NoItems />
        </div>
      )}
    </div>
  );
}
