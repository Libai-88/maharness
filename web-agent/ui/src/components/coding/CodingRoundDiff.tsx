// ui/src/components/coding/CodingRoundDiff.tsx —— 单轮次固定区间 diff 的按需加载与展示。
import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { codingApi } from '../../coding-api';
import type { CodingDiffWire } from '../../generated/contracts';
import { errorText, shortSha } from './coding-format';

interface Props {
  sessionId: string;
  roundId: string;
}

function RoundDiffBody({ diff, roundId }: { diff: CodingDiffWire; roundId: string }) {
  return (
    <>
      <p className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-muted-foreground">
        <span>base {shortSha(diff.baseSha)}</span>
        <span>head {shortSha(diff.headSha)}</span>
        <span>{diff.filesChanged} 文件</span>
        <span>changeId {diff.changeId}</span>
      </p>
      {!!diff.files.length && (
        <ul className="mt-1.5 flex flex-col gap-1">
          {diff.files.map((file) => (
            <li
              key={file.path}
              className="flex items-center justify-between gap-2 rounded-lg bg-background/60 px-2 py-1 font-mono text-[10.5px]"
            >
              <span className="truncate" title={file.path}>
                {file.path}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {file.binary ? '二进制' : `+${file.additions ?? 0} -${file.deletions ?? 0}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <details open className="mt-2 rounded-lg border border-border/70 bg-background/40 px-2.5 py-1.5">
        <summary className="cursor-pointer text-[10.5px] font-medium text-muted-foreground">
          本轮统一 diff{diff.truncated ? '（已截断）' : ''}
        </summary>
        <pre
          data-testid={`coding-round-diff-text-${roundId}`}
          className="mt-1.5 max-h-72 overflow-auto whitespace-pre-wrap break-all font-mono text-[10.5px] leading-relaxed"
        >
          {diff.text || '（本轮没有文本变更）'}
        </pre>
      </details>
    </>
  );
}

export default function CodingRoundDiff({ sessionId, roundId }: Props) {
  const [diff, setDiff] = useState<CodingDiffWire | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    void codingApi
      .getRoundDiff(sessionId, roundId)
      .then((response) => {
        if (!alive) return;
        setDiff(response.diff);
      })
      .catch((reason) => {
        if (!alive) return;
        setDiff(null);
        setError(errorText(reason));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [sessionId, roundId, tick]);

  return (
    <div data-testid={`coding-round-diff-${roundId}`} className="mt-2 rounded-xl border border-border/70 bg-background/45 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[10.5px] font-medium text-muted-foreground">本轮变更（固定本轮提交区间）</p>
        <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => setTick((value) => value + 1)}>
          {loading ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}
          刷新本轮
        </Button>
      </div>
      {loading && !diff && <p className="mt-1 text-[10.5px] text-muted-foreground">正在加载本轮 diff…</p>}
      {error && !loading && <p className="mt-1 text-[10.5px] text-destructive">{error}</p>}
      {diff && (
        <div className="mt-1.5">
          <RoundDiffBody diff={diff} roundId={roundId} />
        </div>
      )}
    </div>
  );
}
