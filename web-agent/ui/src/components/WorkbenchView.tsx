import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { api, subscribeEvents } from '../api';
import { automationApi } from '../automation-api';
import { materialApi } from '../material-api';
import { workbenchApi, type WorkbenchItem, type WorkbenchSummary } from '../workbench-api';
import { focusCandidates } from '../workbench';
import type { RunArtifact } from '../run-api';
import { Button } from './ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty';
import { ScrollArea } from './ui/scroll-area';
import { Skeleton } from './ui/skeleton';
import AutomationQueue from './workbench/AutomationQueue';
import DeskCollections from './workbench/DeskCollections';
import FocusStrip from './workbench/FocusStrip';
import RunLedger from './workbench/RunLedger';
import SystemCheckup from './workbench/SystemCheckup';
import TodoLedger from './workbench/TodoLedger';
import WorkbenchHeader from './workbench/WorkbenchHeader';

interface Props {
  onSession: (id: string) => void;
  onAutomations: () => void;
  onOpenWorkbench?: () => void;
  onChat?: () => void;
}

function WorkbenchLoading() {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-5 md:p-8" data-testid="workbench-loading">
      <Skeleton className="h-24" />
      <Skeleton className="h-28" />
      <Skeleton className="h-60" />
    </div>
  );
}

function WorkbenchError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <AlertCircle />
        <EmptyTitle>工作台暂时不可用</EmptyTitle>
        <EmptyDescription>{message}</EmptyDescription>
      </EmptyHeader>
      <Button variant="outline" onClick={onRetry}>
        <RefreshCw data-icon="inline-start" />
        重试
      </Button>
    </Empty>
  );
}

export default function WorkbenchView({ onSession, onAutomations, onOpenWorkbench, onChat }: Props) {
  const [summary, setSummary] = useState<WorkbenchSummary | null>(null);
  const [error, setError] = useState('');
  const [quick, setQuick] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);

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
      if (timer) clearTimeout(timer);
    };
  }, [load]);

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

  const complete = async (item: WorkbenchItem) => {
    setBusy(item.id);
    try {
      await api(`/api/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ revision: item.revision, lifecycle: 'done' }),
      });
      await load();
      toast.success('已完成一件');
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const confirmAutomation = async (id: string, revision: number) => {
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

  const download = (artifact: RunArtifact) => {
    void materialApi
      .artifact(artifact.runId, artifact.id)
      .then(materialApi.download)
      .catch((reason: unknown) => toast.error(String(reason)));
  };

  if (error) return <WorkbenchError message={error} onRetry={() => void load()} />;
  if (!summary) return <WorkbenchLoading />;

  const candidates = focusCandidates(summary);
  const focusCandidate = candidates.length ? candidates[focusIndex % candidates.length] : null;
  const cycleFocus = () => setFocusIndex((index) => (index + 1) % Math.max(candidates.length, 1));
  const focusQuickAdd = () => document.getElementById('workbench-quick-add')?.focus();

  return (
    <ScrollArea className="min-h-0 flex-1">
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-5 md:p-8" data-testid="workbench-home">
        <WorkbenchHeader summary={summary} onRefresh={() => void load()} onOpenWorkbench={onOpenWorkbench} />
        <FocusStrip
          candidate={focusCandidate}
          total={candidates.length}
          busy={busy === focusCandidate?.item.id}
          onCycle={cycleFocus}
          onExecute={(item) => void execute(item)}
          onComplete={(item) => void complete(item)}
          onQuickAdd={focusQuickAdd}
          onChat={onChat}
        />
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,0.85fr)]">
          <TodoLedger
            summary={summary}
            quick={quick}
            busy={busy}
            onQuickChange={setQuick}
            onAdd={() => void addItem()}
            onExecute={(item) => void execute(item)}
            onComplete={(item) => void complete(item)}
            onChanged={load}
          />
          <div className="flex min-w-0 flex-col gap-5">
            <AutomationQueue
              items={summary.pendingAutomations}
              busy={busy}
              onConfirm={(id, revision) => void confirmAutomation(id, revision)}
              onAutomations={onAutomations}
            />
            <RunLedger runs={summary.recentRuns} onSession={onSession} />
          </div>
        </div>
        <DeskCollections
          projects={summary.projects}
          artifacts={summary.artifacts}
          notes={summary.notes}
          onOpenWorkbench={onOpenWorkbench}
          onDownload={download}
        />
        <SystemCheckup summary={summary} onSession={onSession} onChanged={load} />
      </main>
    </ScrollArea>
  );
}
