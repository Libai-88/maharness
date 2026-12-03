import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Bot,
  Building2,
  CheckCircle2,
  CircleDollarSign,
  Clock3,
  ExternalLink,
  FileText,
  FolderKanban,
  Gauge,
  ListTodo,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import { api, subscribeEvents } from '../api';
import { runLabels } from '../run-api';
import { automationApi } from '../automation-api';
import { workbenchApi, type WorkbenchItem, type WorkbenchProject, type WorkbenchSummary } from '../workbench-api';
import { materialApi } from '../material-api';
import { experienceApi, type ExperienceFinding, type FindingStatus } from '../experience-api';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty';
import { Input } from './ui/input';
import { Field, FieldLabel } from './ui/field';
import { ScrollArea } from './ui/scroll-area';
import { Skeleton } from './ui/skeleton';
import { OrganizationDialog } from './OrganizationDialog';
import { ExperienceFindingsPanel } from './ExperienceFindingsPanel';

interface Props {
  onSession: (id: string) => void;
  onAutomations: () => void;
  onOpenWorkbench: () => void;
}

const roleStateLabels = {
  ready: '可调度',
  busy: '工作中',
  waiting: '等待授权',
  resting: '休整中',
} as const;

const contextPressureLabels = {
  unknown: '未知',
  normal: '正常',
  high: '偏高',
} as const;

function ratio(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function ItemRow({
  item,
  busy,
  onExecute,
  onChanged,
}: {
  item: WorkbenchItem;
  busy: boolean;
  onExecute: () => void;
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);
  const [due, setDue] = useState(item.due ?? '');
  const [dueTime, setDueTime] = useState(item.dueTime ?? '');
  const [note, setNote] = useState(item.note ?? '');
  const [saving, setSaving] = useState(false);
  const save = async (done = false) => {
    setSaving(true);
    try {
      await api(`/api/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ revision: item.revision, ...(done ? { lifecycle: 'done' } : { title, due, dueTime, note }) }),
      });
      setEditing(false);
      await onChanged();
    } catch (reason) {
      toast.error(String(reason));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-start gap-3">
        <ListTodo className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{item.title}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {item.due ? `${item.due}${item.dueTime ? ` ${item.dueTime}` : ''}` : '未排期'}
            {item.note ? ` · ${item.note}` : ''}
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || saving}
          onClick={() => {
            setTitle(item.title);
            setDue(item.due ?? '');
            setDueTime(item.dueTime ?? '');
            setNote(item.note ?? '');
            setEditing((value) => !value);
          }}
        >
          编辑
        </Button>
        <Button size="sm" variant="outline" disabled={busy || saving} onClick={() => void save(true)}>
          完成
        </Button>
        <Button size="sm" variant="outline" disabled={busy || saving} onClick={onExecute}>
          <Play data-icon="inline-start" />
          现在执行
        </Button>
      </div>
      {editing && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field>
            <FieldLabel htmlFor={`title-${item.id}`}>事项</FieldLabel>
            <Input id={`title-${item.id}`} value={title} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`due-${item.id}`}>日期</FieldLabel>
            <Input id={`due-${item.id}`} type="date" value={due} onChange={(event) => setDue(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`time-${item.id}`}>时间</FieldLabel>
            <Input id={`time-${item.id}`} type="time" value={dueTime} onChange={(event) => setDueTime(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`note-${item.id}`}>备注</FieldLabel>
            <Input id={`note-${item.id}`} value={note} onChange={(event) => setNote(event.target.value)} />
          </Field>
          <Button disabled={!title.trim() || saving}>保存</Button>
        </form>
      )}
    </div>
  );
}

export default function WorkbenchView({ onSession, onAutomations, onOpenWorkbench }: Props) {
  const [summary, setSummary] = useState<WorkbenchSummary | null>(null);
  const [error, setError] = useState('');
  const [quick, setQuick] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSummary(await workbenchApi.summary());
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeEvents(
      () => {
        if (!timer)
          timer = setTimeout(() => {
            timer = undefined;
            void load();
          }, 500);
      },
      (state) => {
        if (state === 'open') void load();
      },
    );
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [load]);
  useEffect(() => {

  const addItem = async () => {
    const title = quick.trim();
    if (!title || busy) return;
    setBusy('add');
    try {
      await api('/api/items', {
        method: 'POST',
        body: JSON.stringify({ title, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, operationId: crypto.randomUUID() }),
      });
      setQuick('');
      await load();
      toast.success('已加入工作台');
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const execute = async (item: WorkbenchItem) => {
    setBusy(item.id);
    try {
      const { sessionId } = await workbenchApi.execute(item);
      onSession(sessionId);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const confirm = async (id: string, revision: number) => {
    setBusy(id);
    try {
      await automationApi.confirm(id, revision);
      await load();
      toast.success('自动化已确认');
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };


  if (!summary && !error) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-4 md:p-6">
        <Skeleton className="h-28" />
        <Skeleton className="h-60" />
        <Skeleton className="h-44" />
      </div>
    );
  }

  if (error) {
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <AlertCircle />
          <EmptyTitle>工作台暂时不可用</EmptyTitle>
          <EmptyDescription>{error}</EmptyDescription>
        </EmptyHeader>
        <Button variant="outline" onClick={() => void load()}>
          <RefreshCw data-icon="inline-start" />
          重试
        </Button>
      </Empty>
    );
  }

  const allItems = [...summary!.overdue, ...summary!.todayItems, ...summary!.upcoming, ...summary!.unscheduled];
  const Container = ScrollArea;
  return (
    <Container className="min-h-0 flex-1">
      <main
        className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 md:p-6"
      data-testid="workbench-home"
      >
        <>
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-muted-foreground">{summary!.today}</p>
              <h1 className="mt-1 text-2xl font-semibold tracking-tight">今天从这里继续</h1>
              <p className="mt-1 text-sm text-muted-foreground">事项、自动化、最近结果和可继续处理的任务集中在这里。</p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => void load()}>
                <RefreshCw data-icon="inline-start" />
                刷新
              </Button>
              <Button variant="outline" onClick={onOpenWorkbench}>
                <ExternalLink data-icon="inline-start" />
                完整工作台
              </Button>
            </div>
          </header>
        </>


        <>
          <>
            <div className="grid gap-4 lg:grid-cols-[1.35fr_.65fr]">
              <Card>
                <CardHeader>
                  <CardTitle>今日与待办</CardTitle>
                  <CardDescription>
                    逾期 {summary!.overdue.length} 项 · 今日 {summary!.todayItems.length} 项 · 未排期 {summary!.unscheduled.length} 项
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  <form
                    className="flex gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void addItem();
                    }}
                  >
                    <Input
                      aria-label="新增事项"
                      placeholder="记一件事，例如：整理明天会议资料"
                      value={quick}
                      onChange={(event) => setQuick(event.target.value)}
                    />
                    <Button disabled={!quick.trim() || busy !== null}>
                      {busy === 'add' ? <RefreshCw className="animate-spin" /> : <Plus />}添加
                    </Button>
                  </form>
                  {summary!.overdue.map((item) => (
                    <div key={item.id} className="rounded-lg border border-destructive/30 bg-destructive/5 p-2">
                      <Badge variant="destructive" className="mb-2">
                        逾期
                      </Badge>
                      <ItemRow item={item} busy={busy === item.id} onExecute={() => void execute(item)} onChanged={load} />
                    </div>
                  ))}
                  {[...summary!.todayItems, ...summary!.unscheduled, ...summary!.upcoming].map((item) => (
                    <ItemRow key={item.id} item={item} busy={busy === item.id} onExecute={() => void execute(item)} onChanged={load} />
                  ))}
                  {allItems.length === 0 && (
                    <Empty className="py-8">
                      <EmptyHeader>
                        <CheckCircle2 />
                        <EmptyTitle>今天没有待办</EmptyTitle>
                        <EmptyDescription>可以直接记下一件事，或在会话里让模型整理计划。</EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  )}
                </CardContent>
              </Card>

              <div className="flex flex-col gap-4">
                <Card>
                  <CardHeader>
                    <CardTitle>待确认自动化</CardTitle>
                    <CardDescription>
                      {summary!.pendingAutomations.length ? '周期或监控任务需要你确认后才会执行。' : '没有等待确认的自动化。'}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-2">
                    {summary!.pendingAutomations.slice(0, 4).map((item) => (
                      <div key={item.id} className="flex items-center gap-2 rounded-md border p-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{item.name}</p>
                          <p className="truncate text-xs text-muted-foreground">{item.prompt}</p>
                        </div>
                        <Button size="sm" disabled={busy === item.id} onClick={() => void confirm(item.id, item.revision)}>
                          确认
                        </Button>
                      </div>
                    ))}
                    <Button variant="outline" onClick={onAutomations}>
                      打开自动化
                      <ArrowRight data-icon="inline-end" />
                    </Button>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>最近运行</CardTitle>
                    <CardDescription>点击继续查看对应会话。</CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-2">
                    {summary!.recentRuns.slice(0, 5).map((run) => (
                      <button
                        key={run.id}
                        type="button"
                        className="flex items-center gap-2 rounded-md p-2 text-left hover:bg-muted"
                        onClick={() => onSession(run.sessionId)}
                      >
                        <Clock3 className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate text-sm">{run.objective}</span>
                        <Badge variant={run.status === 'completed' ? 'secondary' : run.status === 'failed' ? 'destructive' : 'outline'}>
                          {runLabels[run.status]}
                        </Badge>
                      </button>
                    ))}
                    {summary!.recentRuns.length === 0 && <p className="text-sm text-muted-foreground">还没有运行记录。</p>}
                  </CardContent>
                </Card>
              </div>
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <Card>
                <CardHeader>
                  <CardTitle>最近产物</CardTitle>
                  <CardDescription>直接下载生成结果。</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  {summary!.artifacts.slice(0, 6).map((artifact) => (
                    <div key={artifact.id} className="flex items-center gap-2">
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-sm">{artifact.label}</span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void workbenchApi
                            .artifact(artifact.runId, artifact)
                            .then(materialApi.download)
                            .catch((error) => toast.error(String(error)))
                        }
                      >
                        下载
                      </Button>
                    </div>
                  ))}
                  {summary!.artifacts.length === 0 && <p className="text-sm text-muted-foreground">还没有生成文件。</p>}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>项目</CardTitle>
                  <CardDescription>当前工作区中的项目。</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  {summary!.projects.slice(0, 6).map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      className="flex items-center gap-2 rounded-md p-2 text-left hover:bg-muted"
                      onClick={onOpenWorkbench}
                    >
                      <FolderKanban className="size-4 text-muted-foreground" />
                      <span className="truncate text-sm">{project.name}</span>
                      <ArrowRight className="ml-auto size-4 text-muted-foreground" />
                    </button>
                  ))}
                  {!summary!.projects.length && <p className="text-sm text-muted-foreground">暂无项目，可在完整工作台中创建。</p>}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>笔记</CardTitle>
                  <CardDescription>最近记录的想法与资料。</CardDescription>
                  <Button variant="outline" onClick={onOpenWorkbench}>
                    管理项目与笔记
                  </Button>
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  {summary!.notes.slice(0, 6).map((note) => (
                    <div key={note.id} className="flex items-start gap-2">
                      <Sparkles className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className="line-clamp-2 text-sm">{note.text || '未命名笔记'}</span>
                    </div>
                  ))}
                  {!summary!.notes.length && <p className="text-sm text-muted-foreground">暂无笔记，可在完整工作台中记录。</p>}
                </CardContent>
              </Card>
            </div>
            <ExperienceFindingsPanel experience={summary!.experience} metrics={summary!.metrics} onSession={onSession} onChanged={load} />
          </>
        )}
                  </div>
                </CardContent>
              </Card>
            ) : null}
          </>
        </>
      </main>
    </Container>
  );
}
