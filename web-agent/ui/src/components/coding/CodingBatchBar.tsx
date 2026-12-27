// ui/src/components/coding/CodingBatchBar.tsx —— CodingSession 多选批量合并审批与批量清理操作条。
import { CheckSquare, GitMerge, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { CodingSessionWire } from '../../generated/contracts';
import { codingOpsApi } from '../../coding-ops-api';

function errorSummary(results: Array<{ ok: boolean; error?: string }>): string {
  const first = results.find((r) => !r.ok && r.error)?.error;
  return first ? `（首条失败原因：${first.slice(0, 80)}）` : '';
}

export function BatchCleanupConfirm({
  targets,
  busy,
  onCancel,
  onConfirm,
}: {
  targets: CodingSessionWire[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [ack, setAck] = useState(false);
  return (
    <div className="mt-2 rounded-xl border border-destructive/40 bg-destructive/5 p-2.5" data-testid="batch-cleanup-confirm">
      <p className="text-[11px] font-medium text-destructive">确认清理以下 {targets.length} 个编码会话的 worktree 与分支？</p>
      <ul className="mt-1 max-h-28 overflow-auto font-mono text-[10px] text-muted-foreground">
        {targets.map((t) => (
          <li key={t.id} className="truncate">
            {t.branch}
          </li>
        ))}
      </ul>
      <label className="mt-2 flex items-center gap-1.5 text-[10.5px]">
        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="batch-cleanup-ack" />
        我已逐个核对并复述上述分支名，确认删除
      </label>
      <div className="mt-2 flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          取消
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={!ack || busy}
          onClick={onConfirm}
          data-testid="batch-cleanup-submit"
        >
          确认批量清理
        </Button>
      </div>
    </div>
  );
}

function useBatchActions(targets: CodingSessionWire[], reset: () => void, onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const runMerge = async () => {
    const ids = targets.map((t) => t.id);
    // 先快照并清空已选再发请求：避免响应返回时误清掉用户在等待期间新勾选的项。
    reset();
    setBusy(true);
    try {
      const res = await codingOpsApi.batch({ action: 'merge', ids });
      toast.success(`已生成 ${res.succeeded} 张合并审批卡${res.failed ? `，${res.failed} 个失败` : ''}${errorSummary(res.results)}`);
      onChanged();
    } catch (e) {
      toast.error(`批量合并失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const runCleanup = async () => {
    setBusy(true);
    try {
      const confirmBranches = targets.map((t) => t.branch);
      const res = await codingOpsApi.batch({ action: 'cleanup', ids: targets.map((t) => t.id), confirmBranches });
      toast.success(`已批量清理 ${res.succeeded} 个会话${res.failed ? `，${res.failed} 个失败` : ''}${errorSummary(res.results)}`);
      reset();
      onChanged();
    } catch (e) {
      toast.error(`批量清理失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return { busy, runMerge, runCleanup };
}

export default function CodingBatchBar({
  sessions,
  checkedIds,
  onCheckedChange,
  onChanged,
}: {
  sessions: CodingSessionWire[];
  checkedIds: Set<string>;
  onCheckedChange: (next: Set<string>) => void;
  onChanged: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const targets = sessions.filter((s) => checkedIds.has(s.id));
  const actions = useBatchActions(
    targets,
    () => {
      onCheckedChange(new Set());
      setConfirming(false);
    },
    onChanged,
  );
  const { busy, runMerge, runCleanup } = actions;

  if (!checkedIds.size) return null;
  return (
    <div className="mb-2 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-2" data-testid="coding-batch-bar">
      <p className="flex items-center justify-between text-[11px] font-medium">
        <span className="flex items-center gap-1">
          <CheckSquare className="size-3" />
          已选 {checkedIds.size} 项
        </span>
        <button type="button" className="text-[10.5px] text-muted-foreground hover:underline" onClick={() => onCheckedChange(new Set())}>
          清空
        </button>
      </p>
      <div className="mt-1.5 flex flex-wrap gap-1">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void runMerge()} data-testid="batch-merge-btn">
          <GitMerge data-icon="inline-start" />
          批量合并审批
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => setConfirming(true)}
          data-testid="batch-cleanup-btn"
        >
          <Trash2 data-icon="inline-start" />
          批量清理
        </Button>
      </div>
      {confirming && (
        <BatchCleanupConfirm targets={targets} busy={busy} onCancel={() => setConfirming(false)} onConfirm={() => void runCleanup()} />
      )}
    </div>
  );
}
