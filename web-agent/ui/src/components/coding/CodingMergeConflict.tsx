// ui/src/components/coding/CodingMergeConflict.tsx —— 合并预检冲突的显式文件列表与重试入口。
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

interface Props {
  conflicts: string[];
  busy: boolean;
  onRetry: () => void;
}

export default function CodingMergeConflict({ conflicts, busy, onRetry }: Props) {
  if (!conflicts.length) return null;
  return (
    <div className="mt-2 rounded-xl border border-destructive/35 bg-destructive/5 px-3 py-2.5" data-testid="coding-merge-conflicts">
      <p className="flex items-center gap-1.5 text-[11px] font-medium text-destructive">
        <AlertTriangle className="size-3.5" />
        与基准分支存在合并冲突（预检未生成审批卡，主工作区未被改动）
      </p>
      <ul className="mt-1.5 flex flex-col gap-0.5">
        {conflicts.map((file) => (
          <li key={file} className="truncate font-mono text-[10.5px] text-destructive/90" title={file}>
            {file}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted-foreground">
        处理方式：在「轮次」里回滚到冲突轮次之前，或修改会话 worktree 后再提交一轮；随后重新检查并重试合并。
      </p>
      <div className="mt-2">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onRetry}>
          {busy && <Spinner data-icon="inline-start" />}
          重新检查冲突并重试
        </Button>
      </div>
    </div>
  );
}
