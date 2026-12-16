import { useCallback, useEffect, useState } from 'react';
import { Check, GitBranch, RefreshCw, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { gitApi, type GitStatus } from '../../api';
import { gitChangeLabel, gitChangeTone } from '../../files-view';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';

type GitChange = { path: string; status: string };

const TONE_CLASS: Record<ReturnType<typeof gitChangeTone>, string> = {
  attention: 'border-state-warning/35 bg-state-attention text-foreground/80',
  success: 'border-state-success/30 bg-[var(--page-wash-moss)] text-foreground/80',
  danger: 'border-destructive/25 bg-destructive/10 text-destructive',
  muted: 'border-border/70 bg-muted/50 text-muted-foreground',
};

function useGitLedger(session?: string, workspaceId?: string) {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<'commit' | 'push' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setStatus(await gitApi.status(session, workspaceId));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [session, workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);
  const act = async (action: 'commit' | 'push') => {
    if (busy || !status?.repo || (action === 'commit' && !message.trim())) return;
    setBusy(action);
    try {
      if (action === 'commit') {
        await gitApi.commit(message.trim(), session, workspaceId);
        setMessage('');
      } else await gitApi.push(session, workspaceId);
      await load();
      toast.success(action === 'commit' ? '已提交' : '已推送');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  return { status, message, setMessage, busy, error, load, act };
}

function GitHeader({ status, count, onRefresh }: { status: GitStatus | null; count: number; onRefresh: () => void }) {
  return (
    <div className="flex items-center gap-2 px-4">
      <GitBranch className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      {status?.repo ? (
        <>
          <span
            title={status.branch}
            className="min-w-0 truncate rounded-md border border-border/70 bg-muted/45 px-1.5 py-0.5 font-mono text-[11px] text-foreground/85"
          >
            {status.branch || '(no branch)'}
          </span>
          {status.ahead > 0 && (
            <span className="shrink-0 rounded-full border border-state-warning/30 bg-state-attention px-1.5 py-0.5 text-[10px] tabular-nums text-foreground/80">
              ↑ {status.ahead}
            </span>
          )}
          <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">{count} 项改动</span>
        </>
      ) : (
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{status ? '非 Git 仓库' : '正在读取…'}</span>
      )}
      <Button variant="ghost" size="icon-sm" aria-label="刷新 Git 状态" onClick={onRefresh}>
        <RefreshCw />
      </Button>
    </div>
  );
}

function CleanCard() {
  return (
    <div className="mx-3 rounded-xl border border-dashed border-border/80 bg-card/55 px-4 py-5 text-center">
      <span className="mx-auto grid size-8 place-items-center rounded-full border border-state-success/30 bg-muted/40">
        <Check className="size-3.5 text-state-success" aria-hidden="true" />
      </span>
      <p className="mt-2 text-[13px] font-medium">工作区干净</p>
      <p className="mt-1 text-[11px] text-muted-foreground">没有待提交的改动</p>
    </div>
  );
}

function ChangeRow({ change, onOpen }: { change: GitChange; onOpen: (path: string) => void }) {
  const label = gitChangeLabel(change.status);
  const tone = gitChangeTone(change.status);
  return (
    <button
      type="button"
      title={`${label} · ${change.path}`}
      onClick={() => onOpen(change.path)}
      className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] text-foreground/80 outline-none transition-colors duration-150 hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35"
    >
      <span
        aria-hidden="true"
        className={cn('inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border font-mono text-[10px]', TONE_CLASS[tone])}
      >
        {change.status === '??' ? 'U' : change.status}
      </span>
      <span className="sr-only">{label}</span>
      <span className="truncate">{change.path}</span>
    </button>
  );
}

function GitChanges({ status, changes, onOpen }: { status: GitStatus | null; changes: GitChange[]; onOpen: (path: string) => void }) {
  if (!status) {
    return (
      <div className="flex flex-col gap-2 px-3">
        <Skeleton className="h-16 rounded-xl" />
        <Skeleton className="h-8 w-[85%]" />
      </div>
    );
  }
  if (status.repo && changes.length === 0) return <CleanCard />;
  return (
    <div className="flex flex-col gap-0.5 px-2.5">
      {changes.map((change) => (
        <ChangeRow key={change.path} change={change} onOpen={onOpen} />
      ))}
    </div>
  );
}

function GitCommitForm({
  status,
  message,
  onMessage,
  busy,
  onCommit,
  onPush,
}: {
  status: GitStatus | null;
  message: string;
  onMessage: (value: string) => void;
  busy: 'commit' | 'push' | null;
  onCommit: () => void;
  onPush: () => void;
}) {
  return (
    <form
      className="mx-3 rounded-xl border border-border/70 bg-card p-3 shadow-[var(--shadow-2xs)]"
      onSubmit={(event) => {
        event.preventDefault();
        onCommit();
      }}
    >
      <p className="mb-2 text-[10px] font-medium tracking-[0.18em] text-muted-foreground">版本便签</p>
      <Field>
        <FieldLabel htmlFor="commit-message">提交信息</FieldLabel>
        <Input
          id="commit-message"
          className="h-8"
          placeholder={status?.repo ? '提交信息…' : '沙箱不是 Git 仓库'}
          value={message}
          onChange={(event) => onMessage(event.target.value)}
          disabled={!status?.repo || busy !== null}
        />
      </Field>
      <p className="mt-2 text-[11px] text-muted-foreground">Enter 提交全部变更（git add -A）</p>
      <div className="mt-3 flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="flex-1"
          disabled={!status?.repo || busy !== null || !status.ahead}
          onClick={onPush}
        >
          {busy === 'push' ? <Spinner data-icon="inline-start" /> : <Upload data-icon="inline-start" />}推送
          {status?.ahead ? ` ${status.ahead}` : ''}
        </Button>
        <Button size="sm" className="flex-1" disabled={!status?.repo || busy !== null || !message.trim()}>
          {busy === 'commit' && <Spinner data-icon="inline-start" />}提交
        </Button>
      </div>
    </form>
  );
}

export default function GitLedger({
  onOpen,
  session,
  workspaceId,
}: {
  onOpen: (path: string) => void;
  session?: string;
  workspaceId?: string;
}) {
  const ledger = useGitLedger(session, workspaceId);
  const changes = [...(ledger.status?.staged ?? []), ...(ledger.status?.changes ?? [])];
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <GitHeader status={ledger.status} count={changes.length} onRefresh={() => void ledger.load()} />
      {ledger.error && (
        <Alert variant="destructive" className="mx-3 w-auto">
          <AlertTitle>Git 操作失败</AlertTitle>
          <AlertDescription>{ledger.error}</AlertDescription>
        </Alert>
      )}
      <ScrollArea className="min-h-0 flex-1">
        <div className="pb-2">
          <GitChanges status={ledger.status} changes={changes} onOpen={onOpen} />
        </div>
      </ScrollArea>
      <GitCommitForm
        status={ledger.status}
        message={ledger.message}
        onMessage={ledger.setMessage}
        busy={ledger.busy}
        onCommit={() => void ledger.act('commit')}
        onPush={() => void ledger.act('push')}
      />
    </div>
  );
}
