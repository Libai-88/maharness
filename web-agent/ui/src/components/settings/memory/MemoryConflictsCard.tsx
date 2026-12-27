import { useState } from 'react';
import { GitMerge } from 'lucide-react';
import type { MemoryConflictActionWire, MemoryConflictItemWire, MemoryFactWire } from '@/generated/contracts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

const SOURCE_LABELS: Record<string, string> = {
  user: '用户',
  agent: 'Agent',
  import: '导入',
};

function FactPanel({ side, fact }: { side: 'A' | 'B'; fact: MemoryFactWire }) {
  return (
    <div className="rounded-xl border border-border/70 bg-muted/25 p-3">
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <Badge variant="outline">{side}</Badge>
        <span>来源：{SOURCE_LABELS[fact.source] ?? fact.source}</span>
        <span className="tabular-nums">置信度 {Math.round(fact.confidence * 100)}%</span>
        {fact.pinned && <span>已置顶</span>}
      </div>
      <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">{fact.text}</p>
    </div>
  );
}

interface ResolveProps {
  conflicts: MemoryConflictItemWire[];
  maxTextLength: number;
  busy: boolean;
  onResolve: (conflict: MemoryConflictItemWire, action: MemoryConflictActionWire, text?: string) => Promise<boolean>;
}

function suggestionFor(conflict: MemoryConflictItemWire, maxTextLength: number): string {
  const joined = `${conflict.a.text.replace(/[。；;\s]+$/u, '')}；${conflict.b.text}`;
  return joined.length > maxTextLength ? joined.slice(0, maxTextLength) : joined;
}

function ConflictActions({
  conflict,
  busy,
  merging,
  mergeText,
  onMergeText,
  onResolve,
}: {
  conflict: MemoryConflictItemWire;
  busy: boolean;
  merging: boolean;
  mergeText: string;
  onMergeText: (value: string) => void;
  onResolve: (action: MemoryConflictActionWire, text?: string) => void;
}) {
  if (merging) {
    return (
      <div className="mt-3 flex flex-col gap-2 rounded-xl border border-border/70 bg-card p-3">
        <Label htmlFor={`merge-${conflict.id}`}>合并后的记忆内容</Label>
        <Textarea
          id={`merge-${conflict.id}`}
          aria-label="合并后的记忆内容"
          rows={3}
          value={mergeText}
          onChange={(event) => onMergeText(event.target.value)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={busy || !mergeText.trim()} onClick={() => onResolve('merge', mergeText.trim())}>
            确认合并
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onMergeText('')}>
            取消合并
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onResolve('keep_a')}>
        保留 A
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onResolve('keep_b')}>
        保留 B
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onResolve('merge', mergeText)}>
        <GitMerge data-icon="inline-start" />
        合并
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onResolve('dismiss')}>
        忽略冲突
      </Button>
    </div>
  );
}

function ConflictRow({
  conflict,
  maxTextLength,
  busy,
  onResolve,
}: {
  conflict: MemoryConflictItemWire;
  maxTextLength: number;
  busy: boolean;
  onResolve: ResolveProps['onResolve'];
}) {
  const [merging, setMerging] = useState(false);
  const [mergeText, setMergeText] = useState('');
  const resolve = async (action: MemoryConflictActionWire, text?: string) => {
    if (action === 'merge' && !merging) {
      setMergeText(suggestionFor(conflict, maxTextLength));
      setMerging(true);
      return;
    }
    const ok = await onResolve(conflict, action, text);
    if (ok) {
      setMerging(false);
      setMergeText('');
    }
  };
  return (
    <li data-testid={`memory-conflict-${conflict.a.id}-${conflict.b.id}`} className="rounded-xl border border-border/70 p-3.5">
      <div className="grid gap-3 md:grid-cols-2">
        <FactPanel side="A" fact={conflict.a} />
        <FactPanel side="B" fact={conflict.b} />
      </div>
      <ConflictActions
        conflict={conflict}
        busy={busy}
        merging={merging}
        mergeText={mergeText}
        onMergeText={(next) => {
          setMergeText(next);
          if (!next && merging) setMerging(false);
        }}
        onResolve={(action, text) => void resolve(action, text)}
      />
    </li>
  );
}

export default function MemoryConflictsCard({ conflicts, maxTextLength, busy, onResolve }: ResolveProps) {
  if (conflicts.length === 0) return null;
  return (
    <Card className="settings-card" data-testid="memory-conflicts-card">
      <CardHeader>
        <CardTitle>待解决的记忆冲突 · {conflicts.length} 组</CardTitle>
        <CardDescription>
          两条长期记忆互相矛盾时不会自动删除任何一条。保留其中一方会撤回另一方；合并会生成一条综合记忆并撤回原两条；忽略只移除冲突标记。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-3">
          {conflicts.map((conflict) => (
            <ConflictRow
              key={`${conflict.a.id}:${conflict.b.id}`}
              conflict={conflict}
              maxTextLength={maxTextLength}
              busy={busy}
              onResolve={onResolve}
            />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
