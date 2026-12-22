import { useEffect, useState } from 'react';
import type { EvidenceStatus, GoalClosureStatus, GoalClosureWire, RunEvidencePack } from '../generated/contracts';
import { runsApi } from '../run-api';

const STATUS_LABELS: Record<EvidenceStatus, string> = {
  fresh: '证据新鲜',
  partial: '证据不完整',
  stale: '证据已过期',
  blocked: '证据阻断',
  superseded: '证据已取代',
};

const LEVEL_LABELS = { low: '低风险', medium: '中风险', high: '高风险', unknown: '风险未知' } as const;

const GOAL_LABELS: Record<GoalClosureStatus, string> = {
  verified: '目标已闭环',
  partial: '目标未闭环',
  stale: '目标已失效',
  blocked: '目标被阻断',
};

function statusTone(status: EvidenceStatus): string {
  if (status === 'blocked' || status === 'stale') return 'text-destructive';
  if (status === 'partial') return 'text-state-attention';
  return 'text-state-success';
}

function goalTone(status: GoalClosureStatus): string {
  if (status === 'blocked' || status === 'stale') return 'text-destructive';
  if (status === 'partial') return 'text-state-attention';
  return 'text-state-success';
}

function GoalBody({ goal }: { goal: GoalClosureWire }) {
  return (
    <div className="mt-1 border-t border-border/60 pt-1" data-testid="run-goal-closure">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-medium">目标闭环</span>
        <span className={goalTone(goal.status)}>{GOAL_LABELS[goal.status]}</span>
        {goal.plan && <span className="text-muted-foreground">计划：{goal.plan.completed ? '已完成' : '未完成'}</span>}
        {goal.context.invalidated.length > 0 && <span className="text-destructive">失效引用 {goal.context.invalidated.length}</span>}
      </div>
      {goal.unmet.length > 0 && <p className="mt-1 break-words text-state-attention">未满足：{goal.unmet.slice(0, 3).join('；')}</p>}
      {goal.nextActions.length > 0 && (
        <p className="mt-1 break-words text-muted-foreground">下一步：{goal.nextActions.slice(0, 2).join('；')}</p>
      )}
    </div>
  );
}

function EvidenceBody({ pack, goal }: { pack: RunEvidencePack; goal?: GoalClosureWire | null }) {
  const hints = [...pack.summary.unverified, ...pack.summary.verified].slice(0, 4);
  const risks = pack.openRisks.slice(0, 3);
  return (
    <div className="mt-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs" data-testid="run-evidence-summary">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-medium">交付证据</span>
        <span className={statusTone(pack.status)}>{STATUS_LABELS[pack.status]}</span>
        <span className="text-muted-foreground">{LEVEL_LABELS[pack.riskHint.level]}</span>
        <span className="text-muted-foreground">v{pack.version}</span>
        {pack.riskHint.tags.map((tag) => (
          <span key={tag} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
            {tag}
          </span>
        ))}
      </div>
      {hints.length > 0 && <p className="mt-1 break-words text-muted-foreground">{hints.join(' · ')}</p>}
      {risks.length > 0 && (
        <p className="mt-1 break-words text-destructive">
          未关闭风险：
          {risks.map((risk) => risk.summary).join('；')}
        </p>
      )}
      {pack.skippedChecks.length > 0 && (
        <p className="mt-1 break-words text-muted-foreground">
          跳过检查：
          {pack.skippedChecks.map((item) => `${item.name}（${item.reason}）`).join('；')}
        </p>
      )}
      {goal && <GoalBody goal={goal} />}
    </div>
  );
}

export default function RunEvidenceSummary({ runId }: { runId: string }) {
  const [pack, setPack] = useState<RunEvidencePack | null>(null);
  const [goal, setGoal] = useState<GoalClosureWire | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    runsApi
      .evidence(runId)
      .then((value) => {
        if (alive) {
          setPack(value.pack);
          setGoal(value.goal ?? null);
          setFailed(false);
        }
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [runId]);
  if (failed) return <p className="mt-2 text-xs text-muted-foreground">证据摘要暂不可用（不影响任务结果）。</p>;
  if (!pack) return null;
  return <EvidenceBody pack={pack} goal={goal} />;
}
