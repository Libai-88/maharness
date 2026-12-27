import { useState } from 'react';
import { Play, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { codingApi } from '../../coding-api';
import type { CodingRoundWire, CodingSessionWire, LocalEngineWire } from '../../generated/contracts';
import { errorText } from './coding-format';
import CodingRoundRow from './CodingRoundRow';
import { useRoundActions } from './use-round-actions';

interface Props {
  session: CodingSessionWire;
  rounds: CodingRoundWire[];
  engines: LocalEngineWire[];
  onChanged: () => void;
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

interface HistoryProps {
  session: CodingSessionWire;
  rounds: CodingRoundWire[];
  diffRoundId: string;
  rollbackConfirmId: string;
  busyId: string;
  onToggleDiff: (roundId: string) => void;
  onAskRollback: (roundId: string) => void;
  onCancelRollback: () => void;
  onConfirmRollback: (roundId: string) => void;
  onFinish: (roundId: string) => void;
  onCancel: (roundId: string) => void;
}

function RoundHistory(props: HistoryProps) {
  const { rounds } = props;
  if (!rounds.length) return null;
  return (
    <ul className="mt-3 flex flex-col gap-2">
      {rounds.map((round) => (
        <CodingRoundRow
          key={round.id}
          sessionId={props.session.id}
          sessionActive={props.session.status === 'active'}
          round={round}
          busy={props.busyId === round.id}
          diffOpen={props.diffRoundId === round.id}
          confirmingRollback={props.rollbackConfirmId === round.id}
          onToggleDiff={props.onToggleDiff}
          onAskRollback={props.onAskRollback}
          onCancelRollback={props.onCancelRollback}
          onConfirmRollback={props.onConfirmRollback}
          onFinish={props.onFinish}
          onCancel={props.onCancel}
        />
      ))}
    </ul>
  );
}

export default function CodingRoundsSection({ session, rounds, engines, onChanged }: Props) {
  const [diffRoundId, setDiffRoundId] = useState('');
  const [rollbackConfirmId, setRollbackConfirmId] = useState('');
  const { busyId, error, finishOrCancel, rollback } = useRoundActions(session.id, onChanged);
  const running = rounds.find((round) => round.status === 'running');

  const confirmRollback = async (roundId: string) => {
    if (!(await rollback(roundId))) return;
    setRollbackConfirmId('');
    setDiffRoundId('');
  };

  return (
    <section className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)]" data-testid="coding-rounds">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold">轮次</p>
        <span className="text-[10.5px] text-muted-foreground">{rounds.length} 轮</span>
      </div>
      {session.status === 'active' ? (
        <RoundComposer sessionId={session.id} engines={engines} hasRunning={!!running} onChanged={onChanged} />
      ) : (
        <p className="mt-2 text-[11px] text-muted-foreground">会话已关闭，不能再开始新轮次。</p>
      )}
      <RoundHistory
        session={session}
        rounds={rounds}
        diffRoundId={diffRoundId}
        rollbackConfirmId={rollbackConfirmId}
        busyId={busyId}
        onToggleDiff={(id) => setDiffRoundId((current) => (current === id ? '' : id))}
        onAskRollback={(id) => setRollbackConfirmId(id)}
        onCancelRollback={() => setRollbackConfirmId('')}
        onConfirmRollback={(id) => void confirmRollback(id)}
        onFinish={(id) => void finishOrCancel(id, 'finish')}
        onCancel={(id) => void finishOrCancel(id, 'cancel')}
      />
      {error && <p className="mt-2 text-[11px] text-destructive">{error}</p>}
      {session.status === 'active' && running?.agent === 'host' && (
        <p className="mt-2 flex items-center gap-1 text-[10.5px] text-muted-foreground">
          <RotateCcw className="size-3" />
          worktree 路径见上方会话信息；修改完成后再点该轮次的「提交本轮」。
        </p>
      )}
    </section>
  );
}
