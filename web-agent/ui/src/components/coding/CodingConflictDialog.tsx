// ui/src/components/coding/CodingConflictDialog.tsx —— 会话 worktree 内冲突人工解决工作流（主工作区零污染）。
import { AlertTriangle, Check, GitMerge, ShieldCheck, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { codingOpsApi, type ConflictFileWire, type ConflictSegmentWire } from '../../coding-ops-api';
import type { CodingSessionWire } from '../../generated/contracts';

type Choice = 'ours' | 'theirs' | 'both';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function conflictSegmentsOf(file: ConflictFileWire): Array<Extract<ConflictSegmentWire, { type: 'conflict' }>> {
  return (file.segments ?? []).filter((s): s is Extract<ConflictSegmentWire, { type: 'conflict' }> => s.type === 'conflict');
}

function choicesOfFile(file: ConflictFileWire, choices: Record<string, Choice>): Choice[] {
  return conflictSegmentsOf(file).map((_, idx) => choices[`${file.path}:${idx}`] ?? 'ours');
}

function notifyStartResult(res: { cleanMerge: boolean; merging: boolean; baseBranch: string; conflicts: ConflictFileWire[] }): void {
  if (res.cleanMerge) toast.success(`基准分支 ${res.baseBranch} 已无冲突合入会话分支`);
  else if (res.merging) toast.warning(`合入 ${res.baseBranch} 产生 ${res.conflicts.length} 个冲突文件，请逐文件解决`);
}

async function submitFileResolution(sessionId: string, file: ConflictFileWire, blockChoices: Choice[]): Promise<string> {
  const res = await codingOpsApi.resolveConflicts(sessionId, [{ path: file.path, blockChoices }]);
  return res.finished ? '所有冲突已解决并生成会话合并提交，可重新发起合并审批' : `已解决当前文件，剩余 ${res.remaining.length} 个文件`;
}

async function runConflictAction(setBusy: (busy: boolean) => void, fn: () => Promise<void>, fallback: string): Promise<void> {
  setBusy(true);
  try {
    await fn();
  } catch (e) {
    toast.error(`${fallback}：${errMsg(e)}`);
  } finally {
    setBusy(false);
  }
}

function useConflictResolver(session: CodingSessionWire, open: boolean, onChanged: () => void) {
  const [merging, setMerging] = useState(false);
  const [files, setFiles] = useState<ConflictFileWire[]>([]);
  const [activePath, setActivePath] = useState('');
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [baseBranch, setBaseBranch] = useState('');
  const [busy, setBusy] = useState(false);

  const applyDetail = (nextMerging: boolean, nextFiles: ConflictFileWire[]) => {
    setMerging(nextMerging);
    setFiles(nextFiles);
    setActivePath((prev) => (nextFiles.some((f) => f.path === prev) ? prev : (nextFiles[0]?.path ?? '')));
  };

  const reload = async () => {
    const d = await codingOpsApi.getConflicts(session.id);
    applyDetail(d.merging, d.conflicts);
  };

  useEffect(() => {
    if (open) void reload().catch((e) => toast.error(`读取冲突状态失败：${errMsg(e)}`));
  }, [open, session.id]);

  const run = (fn: () => Promise<void>, fallback: string) => runConflictAction(setBusy, fn, fallback);

  const start = () =>
    run(async () => {
      const res = await codingOpsApi.startConflicts(session.id, baseBranch.trim() || undefined);
      applyDetail(res.merging, res.conflicts);
      notifyStartResult(res);
      onChanged();
    }, '开始合并失败');

  const submitCurrent = () =>
    run(async () => {
      const file = files.find((f) => f.path === activePath);
      if (!file || file.binary) return;
      const msg = await submitFileResolution(session.id, file, choicesOfFile(file, choices));
      await reload();
      onChanged();
      toast.success(msg);
    }, '提交解决结果失败');

  const abort = () =>
    run(async () => {
      await codingOpsApi.abortConflicts(session.id);
      applyDetail(false, []);
      toast.success('已中止本次合并并恢复会话 worktree 现场');
      onChanged();
    }, '中止合并失败');

  return { merging, files, activePath, setActivePath, choices, setChoices, baseBranch, setBaseBranch, busy, start, submitCurrent, abort };
}

function ConflictBlockCard({
  filePath,
  index,
  segment,
  value,
  onChange,
}: {
  filePath: string;
  index: number;
  segment: { ours: string; theirs: string };
  value: Choice;
  onChange: (choice: Choice) => void;
}) {
  const opts: Array<{ id: Choice; label: string }> = [
    { id: 'ours', label: '采用会话分支' },
    { id: 'theirs', label: '采用基准分支' },
    { id: 'both', label: '两者都保留' },
  ];
  return (
    <div className="rounded-xl border border-border/80 bg-background/70 p-3" data-testid={`conflict-block-${index}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold">冲突块 #{index + 1}</span>
        <div className="flex flex-wrap gap-1">
          {opts.map((o) => (
            <Button
              key={o.id}
              type="button"
              size="sm"
              variant={value === o.id ? 'default' : 'outline'}
              onClick={() => onChange(o.id)}
              data-testid={`conflict-choice-${filePath}-${index}-${o.id}`}
            >
              {value === o.id && <Check data-icon="inline-start" />}
              {o.label}
            </Button>
          ))}
        </div>
      </div>
      <div className="mt-2 grid gap-2 md:grid-cols-2">
        <div>
          <p className="mb-1 text-[10px] font-medium text-sky-600">当前会话（ours）</p>
          <pre className="max-h-48 overflow-auto rounded-lg bg-muted/60 p-2 font-mono text-[11px]">{segment.ours}</pre>
        </div>
        <div>
          <p className="mb-1 text-[10px] font-medium text-amber-600">基准分支（theirs）</p>
          <pre className="max-h-48 overflow-auto rounded-lg bg-muted/60 p-2 font-mono text-[11px]">{segment.theirs}</pre>
        </div>
      </div>
    </div>
  );
}

function ConflictFileBody({
  file,
  choices,
  onChoice,
}: {
  file: ConflictFileWire;
  choices: Record<string, Choice>;
  onChoice: (key: string, choice: Choice) => void;
}) {
  if (file.binary) {
    return (
      <p className="py-6 text-center text-xs text-muted-foreground">
        二进制文件请在终端内使用 git checkout --ours/--theirs 处理后提交轮次。
      </p>
    );
  }
  const blocks = conflictSegmentsOf(file);
  if (!blocks.length) return <p className="py-6 text-center text-xs text-muted-foreground">该文件已无待解决冲突标记。</p>;
  return (
    <div className="flex flex-col gap-3">
      {blocks.map((seg, blockIndex) => (
        <ConflictBlockCard
          key={`${file.path}:${seg.ours}:${seg.theirs}`}
          filePath={file.path}
          index={blockIndex}
          segment={seg}
          value={choices[`${file.path}:${blockIndex}`] ?? 'ours'}
          onChange={(c) => onChoice(`${file.path}:${blockIndex}`, c)}
        />
      ))}
    </div>
  );
}

function ConflictStartPanel({
  baseBranch,
  setBaseBranch,
  busy,
  onStart,
}: {
  baseBranch: string;
  setBaseBranch: (v: string) => void;
  busy: boolean;
  onStart: () => void;
}) {
  return (
    <div className="rounded-xl border border-border bg-background/60 p-4">
      <p className="text-xs font-medium">把基准分支合入会话分支以解决冲突</p>
      <p className="mt-1 text-[11px] text-muted-foreground">解决并提交后会话分支包含最新基准代码，后续合并回基准分支不再冲突。</p>
      <div className="mt-3 flex items-center gap-2">
        <input
          value={baseBranch}
          onChange={(e) => setBaseBranch(e.target.value)}
          placeholder="基准分支（如 main）"
          aria-label="冲突基准分支名"
          className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 font-mono text-xs"
        />
        <Button type="button" disabled={busy} onClick={onStart} data-testid="conflict-start-btn">
          {busy && <Spinner data-icon="inline-start" />}
          合入基准分支
        </Button>
      </div>
    </div>
  );
}

function ConflictWorkspacePanel({ r }: { r: ReturnType<typeof useConflictResolver> }) {
  const current = r.files.find((f) => f.path === r.activePath);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {r.files.map((f) => (
          <Button
            key={f.path}
            type="button"
            size="sm"
            variant={f.path === r.activePath ? 'default' : 'outline'}
            onClick={() => r.setActivePath(f.path)}
            className="font-mono text-[11px]"
          >
            <AlertTriangle className="size-3 text-amber-500" />
            {f.path}
          </Button>
        ))}
      </div>
      {current && (
        <ConflictFileBody file={current} choices={r.choices} onChoice={(k, c) => r.setChoices((prev) => ({ ...prev, [k]: c }))} />
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <Button type="button" variant="ghost" size="sm" disabled={r.busy} onClick={() => void r.abort()}>
          <XCircle data-icon="inline-start" />
          放弃并中止合并
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={r.busy || !current || current.binary}
          onClick={() => void r.submitCurrent()}
          data-testid="conflict-submit-btn"
        >
          {r.busy && <Spinner data-icon="inline-start" />}
          确认当前文件并提交
        </Button>
      </div>
    </div>
  );
}

export default function CodingConflictDialog(props: {
  session: CodingSessionWire;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const r = useConflictResolver(props.session, props.open, props.onChanged);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-w-4xl" data-testid="coding-conflict-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitMerge className="size-4" />
            冲突人工解决
            <Badge variant="outline" className="font-mono text-[10px]">
              {props.session.branch}
            </Badge>
          </DialogTitle>
          <DialogDescription className="flex items-center gap-1.5">
            <ShieldCheck className="size-3.5 text-emerald-600" />
            合并发生在会话专属 worktree 内，主工作区分支与工作区文件全程不受影响。
          </DialogDescription>
        </DialogHeader>
        {r.merging ? (
          <ConflictWorkspacePanel r={r} />
        ) : (
          <ConflictStartPanel baseBranch={r.baseBranch} setBaseBranch={r.setBaseBranch} busy={r.busy} onStart={() => void r.start()} />
        )}
      </DialogContent>
    </Dialog>
  );
}
