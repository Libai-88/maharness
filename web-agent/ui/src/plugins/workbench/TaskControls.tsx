import { useState, type FormEvent } from 'react';
import { m } from 'motion/react';
import { SPRING_SETTLE } from '../../motion/tokens';
import { Plus, Search } from 'lucide-react';
import { parseQuick, taskDefaults } from '../../../../plugins/workbench/model';
import type { Preferences } from './Tasks';
import { Choice, useWorkbench } from './shared';
import { TASK_FILTERS, type TaskFilter, type TaskFilterCounts } from './workbench-utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export function QuickAdd({ onAdded }: { onAdded: () => void }) {
  const { store, L } = useWorkbench();
  const [quick, setQuick] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!quick.trim()) return;
    store.commit((draft) => {
      draft.tasks.unshift({ ...taskDefaults(parseQuick(quick, draft.projects)), _s: false });
      draft.meta.sample = false;
    });
    setQuick('');
    onAdded();
  };
  const legend: [string, string][] = [
    [L('明天', 'tomorrow'), L('日期', 'date')],
    ['!1', L('优先级', 'priority')],
    ['#项目', L('归属', 'project')],
    ['~2', L('番茄', 'pomodoros')],
  ];
  return (
    <form className="wb-quickadd" onSubmit={submit}>
      <span className="wb-quickadd-mark" aria-hidden>
        <Plus />
      </span>
      <div className="wb-quickadd-wrap">
        <InputGroup className="wb-quickadd-group">
          <InputGroupInput
            aria-label={L('快速添加任务', 'Quick add task')}
            value={quick}
            onChange={(event) => setQuick(event.target.value)}
            placeholder={L('做什么？明天 !1 #项目 ~2', 'What needs doing? tomorrow !1 #project ~2')}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton type="submit" disabled={!quick.trim()} className="wb-quickadd-submit">
              <Plus aria-hidden />
              {L('添加', 'Add')}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        <div className="wb-quickadd-legend" aria-hidden>
          {legend.map(([token, meaning]) => (
            <span key={token}>
              <b>{token}</b>
              {meaning}
            </span>
          ))}
        </div>
      </div>
    </form>
  );
}

export function TaskViewBar({
  prefs,
  setPrefs,
  batch,
  setBatch,
  setSelected,
}: {
  prefs: Preferences;
  setPrefs: (patch: Partial<Preferences>) => void;
  batch: boolean;
  setBatch: (value: boolean) => void;
  setSelected: (ids: string[]) => void;
}) {
  const { L, edit } = useWorkbench();
  const options: [string, string][] = [
    ['list', L('列表', 'List')],
    ['board', L('看板', 'Board')],
    ['matrix', L('四象限', 'Matrix')],
    ['timeline', L('时间轴', 'Timeline')],
    ['month', L('月历', 'Calendar')],
  ];
  return (
    <div className="wb-task-bar">
      <Tabs value={prefs.taskView} onValueChange={(taskView) => setPrefs({ taskView })}>
        <TabsList className="wb-view-tablist">
          {options.map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {options.map(([value]) => (
          <TabsContent key={value} value={value} className="hidden" />
        ))}
      </Tabs>
      <div className="wb-task-bar-actions">
        {prefs.taskView === 'list' && (
          <Button
            size="sm"
            variant={batch ? 'secondary' : 'outline'}
            onClick={() => {
              setBatch(!batch);
              setSelected([]);
            }}
          >
            {batch ? L('退出批选', 'Exit selection') : L('批量选择', 'Select tasks')}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => edit({ kind: 'task' })}>
          {L('详细新建', 'New with details')}
        </Button>
      </div>
    </div>
  );
}

function TaskSearchField({ query, setQuery }: { query: string; setQuery: (value: string) => void }) {
  const { L } = useWorkbench();
  return (
    <Field className="wb-filter-search">
      <FieldLabel className="sr-only">{L('搜索任务', 'Search tasks')}</FieldLabel>
      <InputGroup className="wb-search-field">
        <InputGroupAddon>
          <Search aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={L('搜索任务', 'Search tasks')}
          placeholder={L('搜索任务、标签、子任务…', 'Search tasks, tags, subtasks…')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </InputGroup>
    </Field>
  );
}

function ProjectFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { data, L } = useWorkbench();
  return (
    <Field>
      <FieldLabel className="sr-only">{L('项目筛选', 'Filter project')}</FieldLabel>
      <Choice
        label={L('项目筛选', 'Filter project')}
        value={value}
        onChange={onChange}
        options={[
          ['all', L('全部项目', 'All projects')],
          ['none', L('未关联项目', 'Unlinked')],
          ...data.projects.map((p) => [p.id, p.name] as [string, string]),
        ]}
      />
    </Field>
  );
}

function TagFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { data, L } = useWorkbench();
  return (
    <Field>
      <FieldLabel className="sr-only">{L('标签筛选', 'Filter tags')}</FieldLabel>
      <Choice
        label={L('标签筛选', 'Filter tags')}
        value={value}
        onChange={onChange}
        options={[
          ['all', L('全部标签', 'All tags')],
          ...[...new Set(data.tasks.flatMap((task) => task.tags))].map((label) => [label, label] as [string, string]),
        ]}
      />
    </Field>
  );
}

function SortChoice({ prefs, setPrefs }: { prefs: Preferences; setPrefs: (patch: Partial<Preferences>) => void }) {
  const { L } = useWorkbench();
  return (
    <Field>
      <FieldLabel className="sr-only">{L('排序', 'Sort')}</FieldLabel>
      {prefs.taskView === 'board' ? (
        <Choice
          label={L('看板分组', 'Group board')}
          value={prefs.boardGroup}
          onChange={(boardGroup) => setPrefs({ boardGroup })}
          options={[
            ['prio', L('按优先级', 'By priority')],
            ['proj', L('按项目', 'By project')],
            ['tag', L('按标签', 'By tag')],
          ]}
        />
      ) : (
        <Choice
          label={L('排序', 'Sort')}
          value={prefs.taskSort}
          onChange={(taskSort) => setPrefs({ taskSort })}
          options={[
            ['def', L('默认排序', 'Default order')],
            ['prio', L('按优先级', 'By priority')],
            ['due', L('按截止日', 'By due date')],
            ['new', L('最新创建', 'Newest first')],
            ['title', L('按标题', 'By title')],
          ]}
        />
      )}
    </Field>
  );
}

export function TaskFilters({
  prefs,
  setPrefs,
  query,
  setQuery,
  project,
  setProject,
  tag,
  setTag,
}: {
  prefs: Preferences;
  setPrefs: (patch: Partial<Preferences>) => void;
  query: string;
  setQuery: (value: string) => void;
  project: string;
  setProject: (value: string) => void;
  tag: string;
  setTag: (value: string) => void;
}) {
  return (
    <div className="wb-task-filters">
      <TaskSearchField query={query} setQuery={setQuery} />
      <ProjectFilter value={project} onChange={setProject} />
      <TagFilter value={tag} onChange={setTag} />
      <SortChoice prefs={prefs} setPrefs={setPrefs} />
    </div>
  );
}

export function TaskFilterTabs({
  filter,
  onChange,
  counts,
}: {
  filter: TaskFilter;
  onChange: (value: TaskFilter) => void;
  counts: TaskFilterCounts;
}) {
  const { L } = useWorkbench();
  const labels: Record<TaskFilter, [string, string]> = {
    today: ['今天', 'Today'],
    overdue: ['逾期', 'Overdue'],
    upcoming: ['未来', 'Upcoming'],
    all: ['全部', 'All'],
    done: ['已完成', 'Done'],
  };
  return (
    <Tabs value={filter} onValueChange={(value) => onChange(value as TaskFilter)}>
      <TabsList variant="line" className="wb-filter-tablist">
        {TASK_FILTERS.map((value) => (
          <TabsTrigger key={value} value={value} className="wb-filter-tab">
            {filter === value && (
              <m.span
                layoutId="wb-filter-underline"
                data-motion="wb-filter-underline"
                className="wb-filter-underline"
                aria-hidden="true"
                transition={SPRING_SETTLE}
              />
            )}
            {L(...labels[value])}
            <span className="wb-filter-count" aria-hidden>
              {counts[value]}
            </span>
          </TabsTrigger>
        ))}
      </TabsList>
      {TASK_FILTERS.map((value) => (
        <TabsContent key={value} value={value} className="hidden" />
      ))}
    </Tabs>
  );
}

export function TaskFilterNote({ visibleCount, onClear }: { visibleCount: number; onClear: () => void }) {
  const { L } = useWorkbench();
  return (
    <div className="wb-filter-note">
      <Badge variant="secondary">
        {L('已筛选', 'Filtered')} · {visibleCount}
      </Badge>
      <Button variant="ghost" size="xs" onClick={onClear}>
        {L('清除筛选', 'Clear filters')}
      </Button>
    </div>
  );
}
