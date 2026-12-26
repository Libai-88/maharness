import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { MemoryAdminState } from './useMemoryAdmin';
import type { MemorySectionUi } from './useMemoryActions';
import MemoryFactFilters from './MemoryFactFilters';
import MemoryFactForm from './MemoryFactForm';
import MemoryFactList from './MemoryFactList';

interface Props {
  admin: MemoryAdminState;
  ui: MemorySectionUi;
}

export default function MemoryFactsCard({ admin, ui }: Props) {
  const limits = admin.data?.stats.limits;
  const maxTextLength = limits?.factTextMax ?? 1000;
  return (
    <Card className="settings-card" data-testid="memory-facts-card">
      <CardHeader>
        <CardTitle>长期记忆</CardTitle>
        <CardDescription>跨会话保存的事实与偏好，按相关度和置顶优先级注入对话；可检索、编辑、置顶、撤回与清理。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <MemoryFactFilters
          query={admin.query}
          filter={admin.filter}
          stats={admin.data?.stats}
          busy={admin.busy}
          creating={ui.creating}
          onQueryChange={admin.setQuery}
          onFilterChange={admin.setFilter}
          onToggleCreate={ui.toggleCreate}
          onRequestCleanup={ui.requestCleanup}
        />
        {ui.creating && (
          <MemoryFactForm maxTextLength={maxTextLength} saving={admin.busy} onCancel={ui.closeCreate} onSubmit={ui.createFact} />
        )}
        <MemoryFactList admin={admin} ui={ui} />
      </CardContent>
    </Card>
  );
}
