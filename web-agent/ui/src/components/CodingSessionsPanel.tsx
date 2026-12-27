import { useState } from 'react';
import { GitBranch, MessageCircle, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { CodingSessionWire } from '../generated/contracts';
import SessionCreateForm from './coding/SessionCreateForm';
import CodingRoundsSection from './coding/CodingRoundsSection';
import CodingDiffSection from './coding/CodingDiffSection';
import CodingActionsSection from './coding/CodingActionsSection';
import CodingApprovalCards from './coding/CodingApprovalCards';
import CodingCleanupControl from './coding/CodingCleanupControl';
import CodingSessionFilters, { type CodingSessionStatusFilter } from './coding/CodingSessionFilters';
import CodingBatchBar from './coding/CodingBatchBar';
import { formatWhen, runningRoundOf, sessionStatusLabel, shortSha } from './coding/coding-format';
import {
  useCodingCards,
  useCodingDetail,
  useCodingOptions,
  useCodingRefresh,
  useCodingRespond,
  useCodingSessions,
  useDebouncedValue,
} from './coding/use-coding-data';

interface Props {
  currentChatSessionId?: string | null;
  onOpenSession: (sessionId: string) => void;
}

function PanelHeader({ loading, onRefresh }: { loading: boolean; onRefresh: () => void }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-[10px] font-medium tracking-[0.2em] text-muted-foreground">本机 Agent Harness</p>
        <h1 className="mt-1 flex items-center gap-2 text-xl font-semibold tracking-tight">
          <GitBranch className="size-5 text-muted-foreground" />
          编码会话
        </h1>
        <p className="mt-1 text-xs text-muted-foreground">
          持久 linked worktree、按轮次提交与变更审阅；push / PR / 合并回基准分支 / 删除分支必须经过绑定 headSha + digest 的审批卡。
        </p>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={loading} onClick={onRefresh}>
        {loading ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}
        刷新列表与变更
      </Button>
    </header>
  );
}

interface SessionListProps {
  sessions: CodingSessionWire[];
  selectedId: string;
  query: string;
  status: CodingSessionStatusFilter;
  onSelect: (id: string) => void;
  onQueryChange: (value: string) => void;
  onStatusChange: (value: CodingSessionStatusFilter) => void;
  onBatchChanged: () => void;
}

function SessionListRow({
  session,
  active,
  checked,
  onSelect,
  onToggleCheck,
}: {
  session: CodingSessionWire;
  active: boolean;
  checked: boolean;
  onSelect: (id: string) => void;
  onToggleCheck: (id: string) => void;
}) {
  return (
    <li className="flex items-center gap-1">
      <input
        type="checkbox"
        className="size-3.5 shrink-0 accent-primary"
        aria-label={`批量选择 ${session.title}`}
        data-testid={`coding-batch-check-${session.id}`}
        checked={checked}
        onChange={() => onToggleCheck(session.id)}
      />
      <button
        type="button"
        data-testid={`coding-session-${session.id}`}
        data-active={active}
        onClick={() => onSelect(session.id)}
        className={`min-w-0 flex-1 rounded-xl px-2.5 py-2 text-left transition-colors ${active ? 'bg-primary/10 text-foreground' : 'hover:bg-muted/60'}`}
      >
        <span className="flex items-center justify-between gap-2">
          <span className="truncate text-xs font-medium">{session.title}</span>
          <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[9.5px] font-normal">
            {sessionStatusLabel(session.status)}
          </Badge>
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
          <span className="truncate">{session.branch}</span>
          <span className="shrink-0">{formatWhen(session.updatedAt)}</span>
        </span>
      </button>
    </li>
  );
}

function emptyListHint(filtered: boolean, query: string): string {
  if (!filtered) return '还没有编码会话，先在上方选择工作区新建一个。';
  const q = query.trim();
  return `没有匹配${q ? `「${q}」` : ''}的编码会话，试试清除搜索或切换状态。`;
}

function SessionList({ sessions, selectedId, query, status, onSelect, onQueryChange, onStatusChange, onBatchChanged }: SessionListProps) {
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const filtered = !!query.trim() || status !== 'all';
  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return (
    <aside className="rounded-[18px] border border-border/80 bg-card p-2 shadow-[var(--shadow-2xs)]">
      <p className="px-2 py-1.5 text-[10px] font-medium tracking-[0.18em] text-muted-foreground">会话列表 · {sessions.length}</p>
      <CodingSessionFilters query={query} status={status} onQueryChange={onQueryChange} onStatusChange={onStatusChange} />
      <CodingBatchBar sessions={sessions} checkedIds={checkedIds} onCheckedChange={setCheckedIds} onChanged={onBatchChanged} />
      {!sessions.length && <p className="px-2 py-3 text-[11px] text-muted-foreground">{emptyListHint(filtered, query)}</p>}
      <ul className="flex max-h-[60vh] flex-col gap-1 overflow-auto lg:max-h-[70vh]">
        {sessions.map((session) => (
          <SessionListRow
            key={session.id}
            session={session}
            active={session.id === selectedId}
            checked={checkedIds.has(session.id)}
            onSelect={onSelect}
            onToggleCheck={toggleCheck}
          />
        ))}
      </ul>
    </aside>
  );
}

function SessionSummary({ session, onOpenSession }: { session: CodingSessionWire; onOpenSession: (id: string) => void }) {
  return (
    <section
      className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)]"
      data-testid="coding-session-summary"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[10px] font-medium tracking-[0.18em] text-muted-foreground">CodingSession {session.id}</p>
          <h2 className="mt-1 truncate text-base font-semibold tracking-tight">{session.title}</h2>
        </div>
        <div className="flex items-center gap-1.5">
          <Badge variant="secondary" className="font-normal">
            {sessionStatusLabel(session.status)}
          </Badge>
          {session.chatSessionId && (
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenSession(session.chatSessionId!)}>
              <MessageCircle data-icon="inline-start" />
              打开关联聊天
            </Button>
          )}
        </div>
      </div>
      <dl className="mt-3 grid gap-2 text-[11px] sm:grid-cols-2">
        <div className="rounded-xl bg-background/50 px-2.5 py-2">
          <dt className="text-[10px] text-muted-foreground">工作分支</dt>
          <dd className="mt-0.5 break-all font-mono">{session.branch}</dd>
        </div>
        <div className="rounded-xl bg-background/50 px-2.5 py-2">
          <dt className="text-[10px] text-muted-foreground">基准 / 当前提交</dt>
          <dd className="mt-0.5 font-mono">
            {session.baseBranch ?? '当前分支'} · {shortSha(session.baseSha)} → {shortSha(session.headSha)}
          </dd>
        </div>
        <div className="rounded-xl bg-background/50 px-2.5 py-2 sm:col-span-2">
          <dt className="text-[10px] text-muted-foreground">linked worktree（只用于本会话，主工作区分支不变）</dt>
          <dd className="mt-0.5 break-all font-mono text-[10.5px]">{session.worktreePath}</dd>
        </div>
      </dl>
    </section>
  );
}

function DetailPlaceholder({ loading }: { loading: boolean }) {
  return (
    <div className="rounded-[18px] border border-dashed border-border/80 bg-card/50 px-4 py-12 text-center text-xs text-muted-foreground">
      {loading ? '正在加载会话…' : '选择左侧编码会话，或在上方选择工作区新建一个。'}
    </div>
  );
}

export default function CodingSessionsPanel({ currentChatSessionId, onOpenSession }: Props) {
  const { tick, bump } = useCodingRefresh();
  const { workspaces, engines } = useCodingOptions();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<CodingSessionStatusFilter>('all');
  const debouncedQuery = useDebouncedValue(query.trim(), 200);
  const { sessions, setSessions, selectedId, setSelectedId, error: listError } = useCodingSessions(tick, debouncedQuery, status);
  const { detail, diff, loading, error: detailError } = useCodingDetail(selectedId, tick);
  const cards = useCodingCards(selectedId, tick);
  const respondCard = useCodingRespond(bump);
  const error = detailError || listError;
  const running = detail ? runningRoundOf(detail.rounds) : undefined;

  const handleCreated = (session: CodingSessionWire) => {
    setSessions((previous) => [session, ...previous.filter((item) => item.id !== session.id)]);
    setSelectedId(session.id);
    bump();
  };

  const handleCleaned = () => {
    setSelectedId('');
    bump();
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto" data-testid="coding-sessions-panel">
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-5 md:px-6 md:py-7">
        <PanelHeader loading={loading} onRefresh={bump} />
        <SessionCreateForm workspaces={workspaces} currentChatSessionId={currentChatSessionId} onCreated={handleCreated} />
        {error && <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">{error}</p>}
        <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start">
          <SessionList
            sessions={sessions}
            selectedId={selectedId}
            query={query}
            status={status}
            onSelect={setSelectedId}
            onQueryChange={setQuery}
            onStatusChange={setStatus}
            onBatchChanged={bump}
          />
          <div className="flex min-w-0 flex-col gap-4">
            {detail ? (
              <>
                <SessionSummary session={detail.session} onOpenSession={onOpenSession} />
                <CodingApprovalCards cards={cards} onRespond={respondCard} />
                <CodingRoundsSection session={detail.session} rounds={detail.rounds} engines={engines} onChanged={bump} />
                <CodingDiffSection diff={diff} loading={loading} onRefresh={bump} />
                <CodingActionsSection session={detail.session} diff={diff} hasRunningRound={!!running} onChanged={bump} />
                <CodingCleanupControl session={detail.session} hasRunningRound={!!running} onCleaned={handleCleaned} />
              </>
            ) : (
              <DetailPlaceholder loading={loading} />
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
