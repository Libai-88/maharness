import { useState } from 'react';
import { Bot, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import type { WorkbenchSummary } from '../workbench-api';
import { experienceApi, type ExperienceFinding, type FindingStatus } from '../experience-api';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';

type Experience = WorkbenchSummary['experience'];
type Metrics = WorkbenchSummary['metrics'];
type VerificationInput = { runId: string; summary: string; outcome: 'passed' | 'failed' };

interface Props {
  experience: Experience;
  metrics?: Metrics;
  onSession: (id: string) => void;
  onChanged: () => void | Promise<void>;
}

function nextAction(status: FindingStatus): { status: FindingStatus; label: string } | null {
  if (status === 'new' || status === 'reopened') return { status: 'triaged', label: '分诊' };
  if (status === 'triaged') return { status: 'reproduced', label: '建立复现' };
  if (status === 'reproduced') return { status: 'fixing', label: '开始修复' };
  if (status === 'fixing') return { status: 'verifying', label: '进入验证' };
  return null;
}

function useFindingActions(onChanged: Props['onChanged']) {
  const [busy, setBusy] = useState<string | null>(null);
  const [inputs, setInputs] = useState<Record<string, VerificationInput>>({});
  const run = async (id: string, action: () => Promise<unknown>, done: string) => {
    setBusy(id);
    try {
      await action();
      await onChanged();
      toast.success(done);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };
  const advance = (finding: ExperienceFinding, status: FindingStatus) =>
    run(
      finding.id,
      () =>
        status === 'reproduced'
          ? experienceApi.reproduceFinding(finding.id)
          : experienceApi.updateFinding(
              finding.id,
              status,
              status === 'closed' ? '人工例外：人类在回归结果未标记通过的情况下确认关闭。' : undefined,
            ),
      '体验问题状态已更新',
    );
  const verify = (finding: ExperienceFinding) => {
    const input = inputs[finding.id];
    if (!input?.runId.trim() || !input.summary.trim()) return toast.error('填写验证运行 ID 和人工结论后再登记回归结果');
    return run(
      finding.id,
      () => experienceApi.verifyFinding(finding.id, { outcome: input.outcome, runId: input.runId.trim(), summary: input.summary.trim() }),
      input.outcome === 'passed' ? '回归通过，问题已关闭' : '回归失败，问题已重开',
    );
  };
  const evolve = (finding: ExperienceFinding) =>
    run(finding.id, () => experienceApi.evolveFinding(finding.id), '已验证模式已提交到自进化提案');
  const inputOf = (id: string): VerificationInput => inputs[id] ?? { runId: '', summary: '', outcome: 'passed' };
  const setInput = (finding: ExperienceFinding, patch: Partial<VerificationInput>) =>
    setInputs((values) => ({ ...values, [finding.id]: { ...inputOf(finding.id), ...patch } }));
  return { busy, inputOf, setInput, advance, verify, evolve };
}

function ExperienceStats({ experience }: { experience: Experience }) {
  return (
    <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
      <div>
        <p className="text-xs text-muted-foreground">平均体验分</p>
        <p className="mt-1 font-medium">{experience.averageScore === null ? '暂无数据' : `${experience.averageScore}/5`}</p>
      </div>
      <div>
        <p className="text-xs text-muted-foreground">负向复盘</p>
        <p className="mt-1 font-medium">
          {experience.negativeReviews} / {experience.reviewCount}
        </p>
      </div>
      <div>
        <p className="text-xs text-muted-foreground">待分诊问题</p>
        <p className="mt-1 font-medium">{experience.undecidedFindings}</p>
      </div>
      <div>
        <p className="text-xs text-muted-foreground">开放问题</p>
        <p className="mt-1 font-medium">{experience.openFindings}</p>
      </div>
    </div>
  );
}

function ReviewList({ reviews, onSession }: { reviews: Experience['recentReviews']; onSession: (id: string) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">最近复盘</p>
      {reviews.map((review) => (
        <div key={review.id} className="flex items-center gap-2 rounded-md border p-2">
          <Bot className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm">
            {review.originalProviderId} / {review.originalModel} · {review.path === 'fast' ? '快速' : '聚焦'} · {review.suggestionCount}{' '}
            条建议
          </span>
          <Button size="sm" variant="ghost" disabled={!review.sessionId} onClick={() => review.sessionId && onSession(review.sessionId)}>
            打开会话
          </Button>
          <Badge variant={review.verdict === 'negative' ? 'destructive' : review.verdict === 'positive' ? 'secondary' : 'outline'}>
            {review.verdict}
          </Badge>
        </div>
      ))}
      {reviews.length === 0 && <p className="text-sm text-muted-foreground">进入运行诊断，主动触发第一次 AI 使用复盘。</p>}
    </div>
  );
}

interface RowProps {
  finding: ExperienceFinding;
  busy: boolean;
  input: VerificationInput;
  onInput: (patch: Partial<VerificationInput>) => void;
  onAdvance: () => void;
  onVerify: () => void;
  onEvolve: () => void;
}

function eligibleForEvolution(finding: ExperienceFinding): boolean {
  const count = finding.occurrences ?? finding.reviewIds?.length ?? 1;
  return count >= 2 || finding.severity === 'P0' || finding.severity === 'P1';
}

function FindingRow({ finding, busy, input, onInput, onAdvance, onVerify, onEvolve }: RowProps) {
  const action = nextAction(finding.status);
  return (
    <div className="rounded-md border p-2">
      <div className="flex items-center gap-2">
        <ShieldAlert className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{finding.title}</span>
          <span className="text-xs text-muted-foreground">
            {finding.severity} · {finding.status} · 出现 {finding.occurrences ?? finding.reviewIds?.length ?? 1} 次
          </span>
        </span>
        {action && (
          <Button size="sm" variant="outline" disabled={busy} onClick={onAdvance}>
            {action.label}
          </Button>
        )}
      </div>
      {finding.status === 'verifying' && (
        <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
          <Input
            aria-label={`验证运行 ID ${finding.id}`}
            placeholder="绑定一个已结束的验证 Run ID"
            value={input.runId}
            onChange={(event) => onInput({ runId: event.target.value })}
          />
          <Input
            aria-label={`回归结论 ${finding.id}`}
            placeholder="人工核对结论"
            value={input.summary}
            onChange={(event) => onInput({ summary: event.target.value })}
          />
          <div className="flex gap-1">
            <select
              aria-label={`回归结果 ${finding.id}`}
              className="rounded-md border bg-background px-2 text-xs"
              value={input.outcome}
              onChange={(event) => onInput({ outcome: event.target.value as VerificationInput['outcome'] })}
            >
              <option value="passed">通过</option>
              <option value="failed">失败</option>
            </select>
            <Button size="sm" disabled={busy} onClick={onVerify}>
              登记
            </Button>
          </div>
        </div>
      )}
      {finding.status === 'closed' && !finding.evolutionProposalId && eligibleForEvolution(finding) && (
        <div className="mt-2 flex justify-end">
          <Button size="sm" variant="outline" disabled={busy} onClick={onEvolve}>
            提交自进化
          </Button>
        </div>
      )}
      {finding.evolutionProposalId && <p className="mt-2 text-xs text-muted-foreground">自进化提案：{finding.evolutionProposalId}</p>}
    </div>
  );
}

function FindingPool({ findings, onChanged }: { findings: Experience['findings']; onChanged: Props['onChanged'] }) {
  const actions = useFindingActions(onChanged);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">体验问题池</p>
      {findings.slice(0, 4).map((finding) => (
        <FindingRow
          key={finding.id}
          finding={finding}
          busy={actions.busy === finding.id}
          input={actions.inputOf(finding.id)}
          onInput={(patch) => actions.setInput(finding, patch)}
          onAdvance={() => actions.advance(finding, nextAction(finding.status)?.status ?? finding.status)}
          onVerify={() => actions.verify(finding)}
          onEvolve={() => actions.evolve(finding)}
        />
      ))}
      {findings.length === 0 && <p className="text-sm text-muted-foreground">采纳复盘建议后，问题会出现在这里。</p>}
    </div>
  );
}

function MetricsCard({ metrics }: { metrics: Metrics }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>本地体验指标</CardTitle>
        <CardDescription>指标只来自当前租户的本地运行记录，不上传。</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <p className="text-xs text-muted-foreground">首任务成功率</p>
          <p className="mt-1 font-medium">{metrics.firstTaskSuccessRate === null ? '暂无数据' : `${metrics.firstTaskSuccessRate}%`}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">失败后恢复</p>
          <p className="mt-1 font-medium">
            {metrics.recoveredAfterFailureRate === null ? '暂无数据' : `${metrics.recoveredAfterFailureRate}%`}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">无效与重复调用</p>
          <p className="mt-1 font-medium">
            {metrics.invalidToolCalls} / {metrics.duplicateToolCalls}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">累计耗时、模型调用与费用</p>
          <p className="mt-1 font-medium">
            {Math.round(metrics.durationMs / 1000)} 秒 · {metrics.modelCalls} 次 · ${metrics.costUsd.toFixed(4)}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

export function ExperienceFindingsPanel({ experience, metrics, onSession, onChanged }: Props) {
  return (
    <div className="flex flex-col gap-4" data-testid="experience-findings">
      <Card>
        <CardHeader>
          <CardTitle>AI 用户整体体验</CardTitle>
          <CardDescription>只来自你主动触发的本机复盘；事实、AI 评分和人工校准分开保存。</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <ExperienceStats experience={experience} />
          <div className="grid gap-4 lg:grid-cols-2">
            <ReviewList reviews={experience.recentReviews} onSession={onSession} />
            <FindingPool findings={experience.findings} onChanged={onChanged} />
          </div>
        </CardContent>
      </Card>
      {metrics && <MetricsCard metrics={metrics} />}
    </div>
  );
}
