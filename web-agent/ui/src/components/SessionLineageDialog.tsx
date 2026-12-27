// ui/src/components/SessionLineageDialog.tsx —— 会话分支谱系树弹窗（对标 ChatGPT branch navigator / 谱系树）。
import { GitBranch, Loader2, Network } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { sessionBranchApi } from '../session-branch-api';
import type { Session, SessionLineageNode } from '../generated/contracts';

interface Props {
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

async function activateBranchSession(sessionId: string): Promise<void> {
  const full = await sessionBranchApi.getSession(sessionId);
  window.dispatchEvent(new CustomEvent('maharness:session-forked', { detail: { session: full } }));
}

function LineageNodeRow({
  node,
  onActivate,
  busyId,
}: {
  node: SessionLineageNode;
  onActivate: (id: string) => void;
  busyId: string | null;
}) {
  return (
    <li>
      <div
        className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 ${
          node.isCurrent ? 'border-primary/40 bg-primary/8' : 'border-border/70 bg-background/60'
        }`}
      >
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 truncate text-xs font-medium">
            <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{node.title}</span>
            {node.isCurrent && <Badge className="shrink-0 px-1.5 py-0 text-[10px]">当前分支</Badge>}
          </p>
          <p className="mt-0.5 text-[10.5px] text-muted-foreground">
            {node.messageCount} 条消息 · 分叉前缀 {node.forkIndex ?? 0} 条
          </p>
        </div>
        {!node.isCurrent && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busyId !== null}
            onClick={() => onActivate(node.id)}
            data-testid={`lineage-switch-${node.id}`}
          >
            切换到此分支
          </Button>
        )}
      </div>
      {node.children.length > 0 && (
        <ul className="ml-5 mt-1.5 flex flex-col gap-1.5 border-l border-border/70 pl-3">
          {node.children.map((child) => (
            <LineageNodeRow key={child.id} node={child} onActivate={onActivate} busyId={busyId} />
          ))}
        </ul>
      )}
    </li>
  );
}

function useLineageData(sessionId: string, open: boolean, onOpenChange: (open: boolean) => void) {
  const [tree, setTree] = useState<SessionLineageNode | null>(null);
  const [versionCount, setVersionCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    sessionBranchApi
      .lineage(sessionId)
      .then((res) => {
        if (cancelled) return;
        setTree(res.tree);
        setVersionCount(res.versions.length);
      })
      .catch((err) => toast.error(`读取分支谱系失败：${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, sessionId]);

  const onActivate = useCallback(
    (id: string) => {
      setBusyId(id);
      activateBranchSession(id)
        .then(() => onOpenChange(false))
        .catch((err) => toast.error(`切换分支失败：${err instanceof Error ? err.message : String(err)}`))
        .finally(() => setBusyId(null));
    },
    [onOpenChange],
  );
  return { tree, versionCount, loading, busyId, onActivate };
}

function LineageBody({
  tree,
  loading,
  onActivate,
  busyId,
}: {
  tree: SessionLineageNode | null;
  loading: boolean;
  onActivate: (id: string) => void;
  busyId: string | null;
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载分支谱系…
      </div>
    );
  }
  if (!tree) return <p className="py-8 text-center text-xs text-muted-foreground">暂无谱系数据</p>;
  return (
    <ul className="max-h-[60vh] overflow-y-auto pr-1">
      <LineageNodeRow node={tree} onActivate={onActivate} busyId={busyId} />
    </ul>
  );
}

export default function SessionLineageDialog({ session, open, onOpenChange }: Props) {
  const d = useLineageData(session.id, open, onOpenChange);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl" data-testid="session-lineage-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Network className="size-4" />
            分支谱系
          </DialogTitle>
          <DialogDescription>
            查看当前会话家族的分叉关系并在分支间切换{d.versionCount > 0 ? `；当前会话有 ${d.versionCount} 处消息版本可切换` : ''}。
          </DialogDescription>
        </DialogHeader>
        <LineageBody tree={d.tree} loading={d.loading} onActivate={d.onActivate} busyId={d.busyId} />
      </DialogContent>
    </Dialog>
  );
}
