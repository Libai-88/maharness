import type { MemoryFactWire } from '@/generated/contracts';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { MemoryAdminState } from './useMemoryAdmin';
import type { MemorySectionUi } from './useMemoryActions';
import MemoryFactCard from './MemoryFactCard';

function MemoryFactSkeleton() {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/70 px-4 py-3" aria-hidden="true">
      <div className="flex gap-2">
        <Skeleton className="h-5 w-16" />
        <Skeleton className="h-5 w-14" />
        <Skeleton className="h-5 w-20" />
      </div>
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-3 w-40" />
    </div>
  );
}

function FactList({ admin, ui, facts }: { admin: MemoryAdminState; ui: MemorySectionUi; facts: MemoryFactWire[] }) {
  const maxTextLength = admin.data?.stats.limits.factTextMax ?? 1000;
  return (
    <>
      <p className="text-xs text-muted-foreground" data-testid="memory-fact-count">
        {admin.query.trim() || admin.filter !== 'all'
          ? `匹配 ${facts.length} / ${admin.data?.total ?? facts.length} 条`
          : `共 ${admin.data?.total ?? facts.length} 条长期记忆`}
      </p>
      <ul className="flex flex-col gap-2" aria-label="长期记忆列表">
        {facts.map((fact) => (
          <MemoryFactCard
            key={fact.id}
            fact={fact}
            facts={facts}
            editing={ui.editingId === fact.id}
            busy={admin.busy}
            maxTextLength={maxTextLength}
            onEdit={ui.startEdit}
            onSubmitEdit={(target, patch) => ui.updateFact(target.id, patch)}
            onTogglePin={(item) => void ui.togglePin(item)}
            onRevoke={(item) => void ui.revoke(item)}
            onRestore={(item) => void ui.restore(item)}
            onDelete={ui.requestDelete}
          />
        ))}
      </ul>
    </>
  );
}

export default function MemoryFactList({ admin, ui }: { admin: MemoryAdminState; ui: MemorySectionUi }) {
  const facts = admin.data?.facts ?? [];
  if (!admin.data && admin.loading) {
    return (
      <div className="flex flex-col gap-2" data-testid="memory-loading">
        <MemoryFactSkeleton />
        <MemoryFactSkeleton />
      </div>
    );
  }
  if (facts.length === 0) {
    const filtered = Boolean(admin.query.trim()) || admin.filter !== 'all';
    return (
      <Empty className="border border-dashed" data-testid="memory-empty">
        <EmptyHeader>
          <EmptyTitle>{filtered ? '没有匹配的记忆' : '还没有长期记忆'}</EmptyTitle>
          <EmptyDescription>
            {filtered ? '试试调整搜索词或筛选条件。' : '让助手记住你的偏好与约束，或在这里手动新建第一条长期记忆。'}
          </EmptyDescription>
        </EmptyHeader>
        {!filtered && (
          <Button size="sm" variant="outline" onClick={ui.toggleCreate}>
            新建第一条记忆
          </Button>
        )}
      </Empty>
    );
  }
  return <FactList admin={admin} ui={ui} facts={facts} />;
}
