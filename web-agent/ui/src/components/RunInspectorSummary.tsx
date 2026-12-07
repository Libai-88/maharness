import { Badge } from '@/components/ui/badge';
import { useEffect, useState } from 'react';
import { api } from '../api';
import type { RunInfo } from '../run-api';
import { runLabels } from '../run-api';
import type { RunInspectorSummary as RunInspectorSummaryData } from '../run-inspector';

const resumedLabel = (turn?: number): string => {
  if (turn === undefined) return '未记录';
  if (turn < 0) return '首次执行';
  return `第 ${turn + 1} 轮`;
};

const metric = (label: string, value: string) => (
  <div key={label} className="min-w-0">
    <dt className="text-[11px] text-muted-foreground">{label}</dt>
    <dd className="break-words text-sm">{value}</dd>
  </div>
);

const usageNote = (status: RunInfo['usageStatus']): string =>
  status === 'unknown' ? '（用量不完整）' : status === 'estimated' ? '（估算）' : '';

const harnessLabel = (profile: RunInfo['harnessProfile']): string => (profile === 'freehand' ? 'Freehand 档' : 'Guided 档');

const permissionLabel = (profile: RunInfo['authorization']['profile'], readOnly: boolean): string =>
  `权限：${profile === 'developer' ? '开发者' : '标准'}${readOnly ? '（只读）' : ''}`;

function usePendingApprovalCount(runId: string): number | undefined {
  const [count, setCount] = useState<number>();
  useEffect(() => {
    let live = true;
    setCount(undefined);
    const load = () => {
      void api<{ pending: unknown[] }>(`/api/approvals?runId=${encodeURIComponent(runId)}`)
        .then((result) => {
          if (live) setCount(result.pending.length);
        })
        .catch(() => {});
    };
    void load();
    const timer = window.setInterval(load, 5000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [runId]);
  return count;
}

function PendingApprovalBadge({ count }: { count?: number }) {
  if (count === undefined || count === 0) return null;
  return <Badge variant="destructive">审批 {count} 待处理</Badge>;
}

function ResolutionLine({ summary }: { summary: RunInspectorSummaryData }) {
  const parts: string[] = [];
  if (summary.rules) {
    parts.push(`规则：${summary.rules.applied} 生效 · ${summary.rules.ignored} 忽略 · ${summary.rules.conflicts} 冲突`);
  }
  if (summary.capabilities) {
    parts.push(`能力：${summary.capabilities.selected} 选中 / ${summary.capabilities.tools} 工具 · ${summary.capabilities.conflicts} 冲突`);
  }
  return (
    <>
      {parts.length > 0 && <p className="mt-1 break-words text-xs text-muted-foreground">{parts.join(' · ')}</p>}
      {summary.lineage && <p className="mt-1 break-words text-xs text-muted-foreground">{summary.lineage}</p>}
    </>
  );
}

export default function RunInspectorSummary({ run, summary }: { run: RunInfo; summary: RunInspectorSummaryData }) {
  const tone = summary.claimedOnly ? 'destructive' : summary.verdict === '机器验收通过' ? 'default' : 'secondary';
  const pendingApprovals = usePendingApprovalCount(run.id);
  return (
    <section aria-label="运行检查器" data-testid="run-inspector-summary" className="rounded-lg border bg-card/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium">运行检查器</h2>
        <Badge variant="outline">{runLabels[run.status]}</Badge>
        <Badge variant="outline">{harnessLabel(run.harnessProfile)}</Badge>
        <PendingApprovalBadge count={pendingApprovals} />
        <Badge variant={tone}>{summary.verdict}</Badge>
        {summary.claimedOnly && <Badge variant="destructive">未机器验收</Badge>}
        <span className="text-xs text-muted-foreground">
          ${summary.cost.toFixed(4)}
          {usageNote(run.usageStatus)}
        </span>
      </div>
      <p className="mt-1 break-words text-xs text-muted-foreground">
        {run.model} · {permissionLabel(run.authorization.profile, run.authorization.readOnly)} · 费用策略：
        {run.budgetPolicy === 'enforce' ? '硬限制' : '提醒额度'} · 上限：
        {run.budgetUsd === undefined ? '未设置' : `$${run.budgetUsd}`} · 截止时间：
        {run.deadlineAt === undefined ? '未设置' : new Date(run.deadlineAt).toLocaleString()}
      </p>
      <ResolutionLine summary={summary} />
      <dl className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {metric(
          '工具',
          summary.ready
            ? `${summary.tools.total}次 · 成功${summary.tools.succeeded} · 失败${summary.tools.failed} · 进行中${summary.tools.running} · 未知${summary.tools.unknown}`
            : '正在读取…',
        )}
        {metric(
          '副作用',
          summary.ready
            ? `已发生 ${summary.sideEffects.applied} · 未开始 ${summary.sideEffects.notStarted} · 未知 ${summary.sideEffects.unknown} · 只读 ${summary.sideEffects.readOnly}`
            : '正在读取…',
        )}
        {metric('产物 / 子任务', summary.ready ? `${summary.artifacts} / ${summary.children}` : '正在读取…')}
        {metric('模型调用', `${summary.calls} 次`)}
      </dl>
      <p className="mt-2 break-words text-xs text-muted-foreground">
        上下文：
        {summary.context
          ? `${summary.context.inputTokens} / ${summary.context.window} tokens${summary.context.measurement === 'tokenizer' ? '（分词器）' : '（估算）'}`
          : '未记录'}
        {' · '}恢复点：{resumedLabel(summary.resumedFromTurn)}
      </p>
      {summary.problem && (
        <p role="alert" className="mt-2 break-words text-xs text-destructive">
          失败归因：{summary.problem.code} · {summary.problem.stage} · {summary.problem.hint}
        </p>
      )}
      {!summary.problem && summary.error && (
        <p role="alert" className="mt-2 break-words text-xs text-destructive">
          错误：{summary.error}
        </p>
      )}
    </section>
  );
}
