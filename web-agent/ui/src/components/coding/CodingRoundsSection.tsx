import { useState } from 'react';
import { Check, Play, RotateCcw, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { codingApi } from '../../coding-api';
import type { CodingRoundWire, CodingSessionWire, LocalEngineWire } from '../../generated/contracts';
import { errorText, formatWhen, roundHint, roundStatusLabel, shortSha } from './coding-format';

interface Props {
  session: CodingSessionWire;
  rounds: CodingRoundWire[];
  engines: LocalEngineWire[];
  onChanged: () => void;
}

function RoundRow({
  round,
  busy,
  onFinish,
  onCancel,
}: {
  round: CodingRoundWire;
  busy: boolean;
  onFinish: (roundId: string) => void;
  onCancel: (roundId: string) => void;
}) {
  const running = round.status === 'running';
  const hostRound = round.agent === 'host';
  return (
    <li data-testid={`coding-round-${round.id}`} className="rounded-xl border border-border/70 bg-background/50 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Badge variant={round.status === 'failed' ? 'destructive' : 'secondary'} className="font-normal">
            {running && <Spinner data-icon="inline-start" />}
            {roundStatusLabel(round.status)}
          </Badge>
          <span className="truncate text-xs font-medium">{round.objective || '（未填写目标）'}</span>
        </div>
        <div className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
          <span>{hostRound ? '手动' : `引擎 ${round.agent}`}</span>
          <span>·</span>
          <span>{formatWhen(round.createdAt)}</span>
        </div>
      </div>
      <p className={`mt-1 text-[11px] ${round.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>{roundHint(round)}</p>
      {(round.changeId || round.commitSha) && (
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-muted-foreground">
          {round.commitSha && <span>commit {shortSha(round.commitSha)}</span>}
          {round.changeId && <span>changeId {round.changeId}</span>}
          {round.digest && <span>digest {round.digest.slice(0, 12)}…</span>}
          <span>{round.filesChanged} 文件</span>
        </p>
      )}
      {running && hostRound && (
        <div className="mt-2 flex items-center gap-1.5">
          <Button type="button" size="sm" disabled={busy} onClick={() => onFinish(round.id)}>
            {busy ? <Spinner data-icon="inline-start" /> : <Check data-icon="inline-start" />}
            提交本轮
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onCancel(round.id)}>
            <X data-icon="inline-start" />
            放弃本轮
          </Button>
        </div>
      )}
    </li>
  );
}

function EngineSelect({ engines, value, onChange }: { engines: LocalEngineWire[]; value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex min-w-0 flex-1 items-center gap-2 text-[11px] text-muted-foreground md:flex-none">
      执行方式
      <select
        aria-label="执行引擎"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-8 max-w-full rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <option value="host">手动（宿主自行修改 worktree 后提交）</option>
        {engines.map((engine) => (
          <option key={engine.id} value={engine.id}>
            本地引擎：{engine.displayName}
          </option>
        ))}
      </select>
    </label>
  );
}

function ComposerNotes({ hasEngines, hasRunning, error }: { hasEngines: boolean; hasRunning: boolean; error: string }) {
  return (
    <>
      {!hasEngines && (
        <p className="mt-1.5 text-[10.5px] text-muted-foreground">
          没有启用且允许写入（allowWrite）的本地引擎；仍可用手动模式。可在设置 → 本地引擎中启用。
        </p>
      )}
      {hasRunning && <p className="mt-1.5 text-[10.5px] text-muted-foreground">已有进行中的轮次，先提交或放弃它再开启新一轮。</p>}
      {error && <p className="mt-1.5 text-[11px] text-destructive">{error}</p>}
    </>
  );
}

function RoundComposer({
  sessionId,
  engines,
  hasRunning,
  onChanged,
}: {
  sessionId: string;
  engines: LocalEngineWire[];
  hasRunning: boolean;
  onChanged: () => void;
}) {
  const [objective, setObjective] = useState('');
  const [engineId, setEngineId] = useState('host');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const start = async () => {
    if (!objective.trim()) {
      setError('请填写本轮目标');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await codingApi.startRound(sessionId, { objective: objective.trim(), ...(engineId !== 'host' ? { engineId } : {}) });
      setObjective('');
      onChanged();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 rounded-xl border border-border/70 bg-background/40 p-3">
      <label htmlFor="coding-round-objective" className="text-[11px] font-medium text-muted-foreground">
        开始新一轮
      </label>
      <textarea
        id="coding-round-objective"
        aria-label="本轮目标"
        value={objective}
        onChange={(event) => setObjective(event.target.value)}
        rows={2}
        placeholder="描述这一轮要改什么；手动模式可先开启轮次，再自己去 worktree 修改后提交。"
        className="mt-1.5 w-full resize-y rounded-lg border border-border bg-background px-2.5 py-2 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <EngineSelect engines={engines} value={engineId} onChange={setEngineId} />
        <Button type="button" size="sm" disabled={busy || hasRunning} onClick={() => void start()}>
          {busy ? <Spinner data-icon="inline-start" /> : <Play data-icon="inline-start" />}
          开始本轮
        </Button>
      </div>
      <ComposerNotes hasEngines={engines.length > 0} hasRunning={hasRunning} error={error} />
    </div>
  );
}

function RoundHistory({
  rounds,
  busyId,
  onFinish,
  onCancel,
}: {
  rounds: CodingRoundWire[];
  busyId: string;
  onFinish: (roundId: string) => void;
  onCancel: (roundId: string) => void;
}) {
  if (!rounds.length) return null;
  return (
    <ul className="mt-3 flex flex-col gap-2">
      {rounds.map((round) => (
        <RoundRow key={round.id} round={round} busy={busyId === round.id} onFinish={onFinish} onCancel={onCancel} />
      ))}
    </ul>
  );
}

export default function CodingRoundsSection({ session, rounds, engines, onChanged }: Props) {
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const running = rounds.find((round) => round.status === 'running');
  const act = async (roundId: string, action: 'finish' | 'cancel') => {
    setBusyId(roundId);
    setError('');
    try {
      if (action === 'finish') await codingApi.finishRound(session.id, roundId);
      else await codingApi.cancelRound(session.id, roundId);
      onChanged();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusyId('');
    }
  };
  const sessionActive = session.status === 'active';

  return (
    <section className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)]" data-testid="coding-rounds">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold">轮次</p>
        <span className="text-[10.5px] text-muted-foreground">{rounds.length} 轮</span>
      </div>
      {sessionActive ? (
        <RoundComposer sessionId={session.id} engines={engines} hasRunning={!!running} onChanged={onChanged} />
      ) : (
        <p className="mt-2 text-[11px] text-muted-foreground">会话已关闭，不能再开始新轮次。</p>
      )}
      <RoundHistory rounds={rounds} busyId={busyId} onFinish={(id) => void act(id, 'finish')} onCancel={(id) => void act(id, 'cancel')} />
      {error && <p className="mt-2 text-[11px] text-destructive">{error}</p>}
      {sessionActive && running?.agent === 'host' && (
        <p className="mt-2 flex items-center gap-1 text-[10.5px] text-muted-foreground">
          <RotateCcw className="size-3" />
          worktree 路径见上方会话信息；修改完成后再点该轮次的「提交本轮」。
        </p>
      )}
    </section>
  );
}
