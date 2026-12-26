import { Ban, Loader2, Pencil, Pin, PinOff, RotateCcw, Trash2 } from 'lucide-react';
import type { MemoryFactWire } from '@/generated/contracts';
import type { MemoryFactCreateInput, MemoryFactPatchInput } from '@/memory-api';
import { factConfidencePercent, formatMemoryTime, memorySourceLabel, memoryStatusLabel, visibleConflicts } from '@/memory-format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import MemoryFactForm from './MemoryFactForm';

interface Props {
  fact: MemoryFactWire;
  facts: MemoryFactWire[];
  editing: boolean;
  busy: boolean;
  maxTextLength: number;
  onEdit: (id: string | null) => void;
  onTogglePin: (fact: MemoryFactWire) => void;
  onRevoke: (fact: MemoryFactWire) => void;
  onRestore: (fact: MemoryFactWire) => void;
  onDelete: (fact: MemoryFactWire) => void;
  onSubmitEdit: (fact: MemoryFactWire, patch: MemoryFactCreateInput | MemoryFactPatchInput) => Promise<boolean>;
}

function FactBadges({ fact }: { fact: MemoryFactWire }) {
  const statusVariant = fact.status === 'active' ? 'secondary' : fact.status === 'revoked' ? 'destructive' : 'outline';
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge variant={statusVariant}>{memoryStatusLabel(fact.status)}</Badge>
      {fact.pinned && (
        <Badge variant="default" className="gap-1">
          <Pin className="size-3" />
          已置顶
        </Badge>
      )}
      <Badge variant="outline">{memorySourceLabel(fact.source)}</Badge>
      <Badge variant="outline">置信度 {factConfidencePercent(fact.confidence)}</Badge>
    </div>
  );
}

function FactMeta({ fact }: { fact: MemoryFactWire }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      <span>更新于 {formatMemoryTime(fact.ts)}</span>
      {fact.expiresAt !== undefined && <span>过期于 {formatMemoryTime(fact.expiresAt)}</span>}
      <span>ID {fact.id.slice(0, 8)}</span>
    </div>
  );
}

function FactActions({
  fact,
  busy,
  onEdit,
  onTogglePin,
  onRevoke,
  onRestore,
  onDelete,
}: Pick<Props, 'fact' | 'busy' | 'onEdit' | 'onTogglePin' | 'onRevoke' | 'onRestore' | 'onDelete'> & {
  onEdit: (id: string | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => onTogglePin(fact)}>
        {fact.pinned ? <PinOff /> : <Pin />}
        {fact.pinned ? '取消置顶' : '置顶'}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => onEdit(fact.id)}>
        <Pencil />
        编辑
      </Button>
      {fact.status === 'revoked' ? (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRestore(fact)}>
          <RotateCcw />
          恢复
        </Button>
      ) : (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRevoke(fact)}>
          <Ban />
          撤回
        </Button>
      )}
      <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => onDelete(fact)}>
        <Trash2 />
        删除
      </Button>
    </div>
  );
}

function FactContent({ fact, facts }: { fact: MemoryFactWire; facts: MemoryFactWire[] }) {
  const conflicts = visibleConflicts(fact, facts);
  return (
    <div className="flex flex-col gap-2">
      <p className="whitespace-pre-wrap text-sm leading-relaxed">{fact.text}</p>
      {fact.status === 'expired' && <p className="text-xs text-muted-foreground">已过期，不再参与召回；编辑过期时间或恢复生效后再使用。</p>}
      {fact.status === 'revoked' && <p className="text-xs text-muted-foreground">已撤回，保留审计记录；恢复后重新参与召回。</p>}
      {conflicts.length > 0 && (
        <p className="text-xs text-muted-foreground">
          冲突引用 {conflicts.length} 条：{conflicts.join('；')}
        </p>
      )}
    </div>
  );
}

export default function MemoryFactCard({ fact, facts, editing, busy, maxTextLength, onEdit, onSubmitEdit, ...actions }: Props) {
  return (
    <li
      data-testid={`memory-fact-${fact.id}`}
      data-status={fact.status}
      className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FactBadges fact={fact} />
        {!editing && <FactActions fact={fact} busy={busy} onEdit={onEdit} {...actions} />}
      </div>
      {editing ? (
        <MemoryFactForm
          initial={fact}
          maxTextLength={maxTextLength}
          saving={busy}
          onCancel={() => onEdit(null)}
          onSubmit={(patch) => onSubmitEdit(fact, patch)}
        />
      ) : (
        <>
          <FactContent fact={fact} facts={facts} />
          <FactMeta fact={fact} />
        </>
      )}
      {busy && !editing && <Loader2 className="size-3 animate-spin text-muted-foreground" aria-hidden="true" />}
    </li>
  );
}
