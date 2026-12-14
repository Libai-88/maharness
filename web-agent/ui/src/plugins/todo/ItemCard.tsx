import type { RunInfo } from '../../run-api';
import { runLabels } from '../../run-api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import ItemActions from './ItemActions';
import { statuses, type Row } from './types';

export default function ItemCard({
  item,
  projects,
  busy,
  activeRun,
  onOpen,
  onEdit,
  onExecute,
  onPatch,
}: {
  item: Row;
  projects: { id: string; name: string }[];
  busy: boolean;
  activeRun?: RunInfo;
  onOpen: () => void;
  onEdit: () => void;
  onExecute: () => void;
  onPatch: (change: Record<string, unknown>) => void;
}) {
  const attempt = item.attempts[0];
  return (
    <Card data-testid="personal-item">
      <CardHeader>
        <CardTitle>
          <Button variant="link" className="h-auto whitespace-normal p-0 text-left" onClick={onOpen}>
            {item.title}
          </Button>
        </CardTitle>
        <CardDescription>
          {item.due || '未排期'}
          {item.dueTime ? ` ${item.dueTime} ${item.timeZone}` : ''}
          {item.pid ? ` · ${projects.find((p) => p.id === item.pid)?.name ?? item.pid}` : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Badge>{statuses[item.lifecycle]}</Badge>
        <Badge variant="outline">优先级 {item.prio}</Badge>
        {activeRun && <Badge variant="secondary">{runLabels[activeRun.status]}</Badge>}
        {attempt?.run && !activeRun && <span className="text-sm text-muted-foreground">最近执行：{runLabels[attempt.run.status]}</span>}
      </CardContent>
      <ItemActions item={item} busy={busy} activeRun={activeRun} onEdit={onEdit} onExecute={onExecute} onPatch={onPatch} />
    </Card>
  );
}
