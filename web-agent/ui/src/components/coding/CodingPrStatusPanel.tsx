// ui/src/components/coding/CodingPrStatusPanel.tsx —— GitHub PR 状态同步卡片 + 冲突人工解决常驻入口。
import { ExternalLink, GitPullRequest, RefreshCw, Split } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { codingOpsApi, type PullRequestStatusWire } from '../../coding-ops-api';
import type { CodingSessionWire } from '../../generated/contracts';
import CodingConflictDialog from './CodingConflictDialog';

function PrStatusBadge({ pr }: { pr: PullRequestStatusWire }) {
  if (!pr.found) return <Badge variant="secondary">未找到关联 PR</Badge>;
  const label = pr.merged ? '已合并' : pr.state === 'open' ? (pr.draft ? '草稿 PR' : '开放中') : '已关闭';
  return (
    <Badge variant={pr.merged || pr.state === 'open' ? 'default' : 'secondary'} data-testid="pr-status-badge">
      PR #{pr.number} · {label}
      {pr.mergeableState ? ` · ${pr.mergeableState}` : ''}
    </Badge>
  );
}

export default function CodingPrStatusPanel({ session, onChanged }: { session: CodingSessionWire; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [pr, setPr] = useState<PullRequestStatusWire | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const sync = async () => {
    setBusy(true);
    try {
      const res = await codingOpsApi.fetchPrStatus(session.id);
      setPr(res.pr);
      toast.success(res.pr.found ? `已同步 PR #${res.pr.number} 最新状态` : 'GitHub 上暂无匹配该分支的 PR');
    } catch (e) {
      toast.error(`同步 PR 状态失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 rounded-xl border border-border/70 bg-background/40 px-3 py-2.5" data-testid="coding-pr-status-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[11px] font-medium">
          <GitPullRequest className="size-3.5 text-muted-foreground" />
          PR 状态与冲突解决
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void sync()} data-testid="pr-status-sync-btn">
            {busy ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}
            同步 PR 状态
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={session.status !== 'active'}
            onClick={() => setDialogOpen(true)}
            data-testid="open-conflict-resolver-btn"
          >
            <Split data-icon="inline-start" />
            冲突人工解决
          </Button>
        </div>
      </div>
      {pr && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
          <PrStatusBadge pr={pr} />
          {pr.title && <span className="text-muted-foreground">{pr.title}</span>}
          {pr.url && (
            <a href={pr.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sky-600 hover:underline">
              在 GitHub 打开 <ExternalLink className="size-3" />
            </a>
          )}
        </div>
      )}
      <CodingConflictDialog session={session} open={dialogOpen} onOpenChange={setDialogOpen} onChanged={onChanged} />
    </div>
  );
}
