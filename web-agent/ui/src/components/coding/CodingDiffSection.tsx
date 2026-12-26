import { RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { CodingDiffWire } from '../../generated/contracts';
import { shortSha } from './coding-format';

interface Props {
  diff: CodingDiffWire | null;
  loading: boolean;
  onRefresh: () => void;
}

function DiffFileRow({ file }: { file: CodingDiffWire['files'][number] }) {
  return (
    <li className="flex items-center justify-between gap-2 rounded-lg bg-background/50 px-2.5 py-1.5">
      <span className="truncate font-mono text-[11px]" title={file.path}>
        {file.path}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] text-muted-foreground">
        {file.binary ? (
          <span>二进制</span>
        ) : (
          <>
            <span className="text-emerald-600">+{file.additions ?? 0}</span>
            <span className="text-destructive">-{file.deletions ?? 0}</span>
          </>
        )}
      </span>
    </li>
  );
}

export default function CodingDiffSection({ diff, loading, onRefresh }: Props) {
  return (
    <section className="rounded-[18px] border border-border/80 bg-card px-4 py-4 shadow-[var(--shadow-2xs)]" data-testid="coding-diff">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <p className="text-xs font-semibold">变更审阅</p>
          {diff && (
            <>
              <Badge variant="secondary" className="font-normal">
                {diff.filesChanged} 文件
              </Badge>
              {diff.dirtyFiles > 0 && (
                <Badge variant="destructive" className="font-normal">
                  有 {diff.dirtyFiles} 个未提交文件
                </Badge>
              )}
            </>
          )}
        </div>
        <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={onRefresh}>
          {loading ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}
          刷新变更
        </Button>
      </div>
      {!diff ? (
        <p className="mt-2 text-[11px] text-muted-foreground">暂无可审阅变更（会话可能已关闭或尚未加载）。</p>
      ) : (
        <>
          <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-muted-foreground">
            <span>base {shortSha(diff.baseSha)}</span>
            <span>head {shortSha(diff.headSha)}</span>
            <span>changeId {diff.changeId}</span>
            <span>digest {diff.digest.slice(0, 12)}…</span>
          </p>
          {diff.dirtyFiles > 0 && (
            <p className="mt-2 text-[11px] text-destructive">工作树有未提交修改：请先提交为轮次（或放弃）再进行 push / PR / 删除分支。</p>
          )}
          {!!diff.files.length && (
            <ul className="mt-2.5 flex max-h-56 flex-col gap-1 overflow-auto">
              {diff.files.map((file) => (
                <DiffFileRow key={file.path} file={file} />
              ))}
            </ul>
          )}
          <details className="mt-2.5 rounded-xl border border-border/70 bg-background/40 px-3 py-2">
            <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground">
              查看统一 diff{diff.truncated ? '（已截断）' : ''}
            </summary>
            <pre
              data-testid="coding-diff-text"
              className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-all font-mono text-[10.5px] leading-relaxed"
            >
              {diff.text || '（暂无变更）'}
            </pre>
          </details>
        </>
      )}
    </section>
  );
}
