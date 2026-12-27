/**
 * ui/src/components/coding/CodingCleanupControl.tsx —— 删除 CodingSession 的 worktree 与本地分支。
 * 需要用户复述分支名确认，避免误删未推送提交；运行中轮次由后端再次拒绝。
 */
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { codingApi } from '../../coding-api';
import type { CodingSessionWire } from '../../generated/contracts';
import { errorText } from './coding-format';

interface Props {
  session: CodingSessionWire;
  hasRunningRound: boolean;
  onCleaned: () => void;
}

interface ConfirmProps {
  sessionId: string;
  branch: string;
  confirm: string;
  busy: boolean;
  error: string;
  onConfirmChange: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}

function CleanupConfirmForm({ sessionId, branch, confirm, busy, error, onConfirmChange, onClose, onSubmit }: ConfirmProps) {
  const matched = confirm.trim() === branch;
  return (
    <div className="mt-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3" data-testid={`coding-cleanup-confirm-${sessionId}`}>
      <label className="flex flex-col gap-1 text-[10.5px] text-destructive">
        输入分支名 <span className="font-mono">{branch}</span> 确认清理
        <input
          aria-label="输入分支名确认清理"
          value={confirm}
          onChange={(event) => onConfirmChange(event.target.value)}
          placeholder={branch}
          className="h-8 rounded-lg border border-border bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        />
      </label>
      {error && <p className="mt-2 text-[11px] text-destructive">{error}</p>}
      <div className="mt-2.5 flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button type="button" variant="destructive" size="sm" disabled={!matched || busy} onClick={onSubmit}>
          {busy && <Spinner data-icon="inline-start" />}
          确认清理
        </Button>
      </div>
    </div>
  );
}

function CleanupHeader({ hasRunningRound, busy, onToggle }: { hasRunningRound: boolean; busy: boolean; onToggle: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <p className="text-xs font-semibold">清理会话</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          删除 linked worktree 与本地分支；未推送提交会丢失，清理后会话记录标记为已清理。若 worktree 已被外部删除，会安全 prune
          登记并删除本地分支。
        </p>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={hasRunningRound || busy} onClick={onToggle}>
        <Trash2 data-icon="inline-start" />
        清理 worktree 与分支
      </Button>
    </div>
  );
}

export default function CodingCleanupControl({ session, hasRunningRound, onCleaned }: Props) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const cleanup = async () => {
    if (confirm.trim() !== session.branch || busy) return;
    setBusy(true);
    setError('');
    try {
      await codingApi.cleanupSession(session.id, confirm.trim());
      toast.success('已清理编码会话、worktree 与本地分支');
      setOpen(false);
      setConfirm('');
      onCleaned();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)]" data-testid="coding-cleanup">
      <CleanupHeader
        hasRunningRound={hasRunningRound}
        busy={busy}
        onToggle={() => {
          setOpen((value) => !value);
          setError('');
        }}
      />
      {hasRunningRound && <p className="mt-2 text-[10.5px] text-muted-foreground">有进行中的轮次，先提交或放弃后再清理。</p>}
      {open && (
        <CleanupConfirmForm
          sessionId={session.id}
          branch={session.branch}
          confirm={confirm}
          busy={busy}
          error={error}
          onConfirmChange={setConfirm}
          onClose={() => setOpen(false)}
          onSubmit={() => void cleanup()}
        />
      )}
    </section>
  );
}
