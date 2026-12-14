import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api';
import { materialApi, type Material, type MaterialRef } from '../../material-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { toast } from 'sonner';
import RunFiles from '../../components/RunFiles';
import { EmptyHint } from '@/components/ui/empty';
import ItemCard from './ItemCard';
import { openSession, type Row } from './types';
import { LegacyDialog, PreviewDialog } from './ItemDialogs';
import ItemEditDialog from './ItemEditDialog';
import ItemDetailDialog from './ItemDetailDialog';
import { useItemsData, useItemsMutation } from './use-items';
export default function PersonalItemsView({ overview = false }: { overview?: boolean }) {
  const { items, projects, error, loaded, load } = useItemsData();
  const { busy, setBusy, mutate } = useItemsMutation(load);
  const [filter, setFilter] = useState('open'),
    [quick, setQuick] = useState('');
  const [editing, setEditing] = useState<Row>(),
    [detail, setDetail] = useState<string | undefined>(() => new URLSearchParams(location.search).get('item') ?? undefined),
    [viewing, setViewing] = useState<Material>();
  const quickOperation = useRef({ title: '', id: '' });
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    const refs = editing?.materials ?? items.find((item) => item.id === detail)?.materials ?? [];
    void Promise.all(
      refs.map(async (ref) => {
        try {
          return [ref.id, (await materialApi.get(ref.id)).name] as const;
        } catch {
          return [ref.id, '文件不可用'] as const;
        }
      }),
    ).then((entries) => {
      if (alive) setNames((current) => ({ ...current, ...Object.fromEntries(entries) }));
    });
    return () => {
      alive = false;
    };
  }, [editing?.materials, detail, items]);
  const [workspacePath, setWorkspacePath] = useState('');
  const [legacy, setLegacy] = useState<{ id: string; title: string; status: string }[]>();
  const patch = (item: Row, change: Record<string, unknown>) =>
    api(`/api/items/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: JSON.stringify({ revision: item.revision, ...change }) });
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!quick.trim()) return;
    if (quickOperation.current.title !== quick) quickOperation.current = { title: quick, id: crypto.randomUUID() };
    const ok = await mutate(() =>
      api('/api/items', {
        method: 'POST',
        body: JSON.stringify({
          title: quick,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          operationId: quickOperation.current.id,
        }),
      }),
    );
    if (ok) {
      setQuick('');
      quickOperation.current = { title: '', id: '' };
    }
  }
  async function execute(item: Row, newAttempt = false) {
    await mutate(async () => {
      const value = await api<{ sessionId: string }>(`/api/items/${item.id}/execute`, {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ revision: item.revision, newAttempt }),
      });
      openSession(value.sessionId);
    });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const ok = await mutate(() =>
      patch(editing, {
        title: editing.title,
        note: editing.note,
        prio: editing.prio,
        due: editing.due,
        dueTime: editing.dueTime ?? '',
        timeZone: editing.timeZone,
        repeat: editing.repeat,
        pid: editing.pid,
        materials: editing.materials,
      }),
    );
    if (ok) setEditing(undefined);
  }
  async function attachFiles(files: FileList | null) {
    if (!editing || !files) return;
    setBusy(true);
    try {
      if (editing.materials.length + files.length > 10) throw new Error('最多关联10个文件');
      const added: MaterialRef[] = [];
      for (const file of Array.from(files)) {
        const value = await materialApi.upload(file);
        added.push({ id: value.id, version: value.version });
      }
      setEditing((current) => (current ? { ...current, materials: [...current.materials, ...added] } : current));
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  }
  const active = (item: Row) =>
    item.attempts.find((a) => a.run && ['queued', 'running', 'waiting_approval', 'stopping'].includes(a.run.status));
  const selected = items.find((item) => item.id === detail);
  const dateFor = (item: Row) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: item.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const today = (item: Row) => !!item.due && item.due <= dateFor(item) && !['done', 'archived'].includes(item.lifecycle);
  const rows = items.filter((item) =>
    filter === 'open'
      ? !['done', 'archived'].includes(item.lifecycle)
      : filter === 'today'
        ? today(item)
        : filter === 'next'
          ? item.lifecycle === 'todo' && item.due > dateFor(item)
          : filter === 'all'
            ? true
            : item.lifecycle === filter,
  );
  const renderCard = (item: Row) => {
    const attempt = active(item);
    return (
      <ItemCard
        key={item.id}
        item={item}
        projects={projects}
        busy={busy}
        activeRun={attempt?.run}
        onOpen={() => setDetail(item.id)}
        onEdit={() => setEditing(structuredClone(item))}
        onExecute={() => void execute(item)}
        onPatch={(change) => void mutate(() => patch(item, change))}
      />
    );
  };
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-[-0.02em]">{overview ? '工作台' : '待办'}</h1>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void load()}>
            刷新
          </Button>
          {overview ? (
            <Button variant="outline" onClick={() => (location.href = '/workbench.html')}>
              完整工作台
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() =>
                void api<{ cards: NonNullable<typeof legacy> }>('/api/plugins/todo/board/cards')
                  .then((value) => setLegacy(value.cards))
                  .catch((e) => toast.error(String(e)))
              }
            >
              历史清单
            </Button>
          )}
        </div>
      </header>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>读取失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <form onSubmit={add} className="flex gap-2">
        <Input
          aria-label="新增个人事项"
          value={quick}
          onChange={(e) => setQuick(e.target.value)}
          placeholder="记录一件事…"
          maxLength={200}
        />
        <Button disabled={busy || !quick.trim() || !loaded} type="submit">
          添加
        </Button>
      </form>
      {overview ? (
        <>
          <section className="flex flex-col gap-3" aria-label="今日事项">
            <h2 className="text-sm font-medium text-muted-foreground">今日及逾期事项</h2>
            {items.filter(today).map(renderCard)}
            {!items.some(today) && <EmptyHint text="暂无今日事项" />}
          </section>
          <section className="flex flex-col gap-3" aria-label="正在执行">
            <h2 className="text-sm font-medium text-muted-foreground">正在执行</h2>
            {items.filter((item) => active(item)).map(renderCard)}
            {!items.some((item) => active(item)) && <EmptyHint text="暂无执行中的事项" />}
          </section>
          <section className="flex flex-col gap-3" aria-label="最近结果">
            <h2 className="text-sm font-medium text-muted-foreground">最近结果与待确认事项</h2>
            {items
              .filter((item) => item.lifecycle === 'review' || item.attempts.some((a) => a.run?.status === 'completed'))
              .sort((a, b) => (b.attempts[0]?.run?.updatedAt ?? b.updatedAt) - (a.attempts[0]?.run?.updatedAt ?? a.updatedAt))
              .slice(0, 8)
              .map((item) => (
                <div key={item.id}>
                  {renderCard(item)}
                  {item.executionSessionId && (
                    <RunFiles sessionId={item.executionSessionId} revision={item.attempts[0]?.run?.updatedAt} onOpen={setViewing} />
                  )}
                </div>
              ))}
          </section>
        </>
      ) : (
        <>
          <ToggleGroup
            type="single"
            variant="outline"
            value={filter}
            onValueChange={(value) => {
              if (value) setFilter(value);
            }}
            className="flex-wrap"
          >
            {[
              ['open', '未完成'],
              ['today', '今日'],
              ['next', '接下来'],
              ['all', '全部'],
              ['done', '已完成'],
              ['archived', '已归档'],
            ].map(([value, label]) => (
              <ToggleGroupItem key={value} value={value}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {rows.map(renderCard)}
          {loaded && !rows.length && <EmptyHint text="暂无事项，先记一件想做的事吧" />}
        </>
      )}
      <ItemEditDialog
        editing={editing}
        setEditing={setEditing}
        projects={projects}
        names={names}
        busy={busy}
        workspacePath={workspacePath}
        setWorkspacePath={setWorkspacePath}
        attachFiles={attachFiles}
        mutate={mutate}
        save={save}
        onClose={() => setEditing(undefined)}
      />
      <ItemDetailDialog
        selected={selected}
        busy={busy}
        names={names}
        mutate={mutate}
        execute={execute}
        onView={setViewing}
        onClose={() => setDetail(undefined)}
      />
      <LegacyDialog
        legacy={legacy}
        busy={busy}
        onClose={() => setLegacy(undefined)}
        onImport={(id) => void mutate(() => api(`/api/items/import-legacy/${encodeURIComponent(id)}`, { method: 'POST' }))}
      />
      <PreviewDialog viewing={viewing} onClose={() => setViewing(undefined)} />
    </main>
  );
}
