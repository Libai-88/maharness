import { useCallback, useEffect, useState } from 'react';
import { AlarmClock, BellRing } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { workbenchGovApi, type DueReminderRow } from '../../utils/wave55-api';

function ReminderRow({ row, onSnooze }: { row: DueReminderRow; onSnooze: (id: string, min: number) => void }) {
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background/80 px-3 py-2 text-xs"
      data-testid={`due-reminder-${row.item.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={row.level === 'critical' ? 'destructive' : row.level === 'warning' ? 'secondary' : 'outline'}>
          {row.state === 'overdue' ? `逾期 ${Math.max(1, Math.round(row.overdueMinutes))} 分钟` : '30 分钟内到期'}
        </Badge>
        <span className="font-medium">{row.item.title}</span>
        {row.item.due ? (
          <span className="text-muted-foreground">
            {row.item.due} {row.item.dueTime || ''}
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5">
        <Button size="sm" variant="outline" onClick={() => onSnooze(row.item.id, 15)} data-testid={`snooze-15-${row.item.id}`}>
          <AlarmClock data-icon="inline-start" /> 15 分钟后
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onSnooze(row.item.id, 60)} data-testid={`snooze-60-${row.item.id}`}>
          1 小时
        </Button>
      </div>
    </li>
  );
}

export default function WorkbenchDueReminders() {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const [rows, setRows] = useState<DueReminderRow[]>([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await workbenchGovApi.reminders(timeZone);
      const list = Array.isArray(res?.items) ? res.items : [];
      setRows(list.filter((r) => Boolean(r?.item?.id && typeof r.item.title === 'string')));
      setLoaded(true);
    } catch {
      setLoaded(false);
    }
  }, [timeZone]);

  useEffect(() => {
    void load();
  }, [load]);

  const snooze = async (itemId: string, minutes: number) => {
    await workbenchGovApi.snooze(itemId, minutes);
    await load();
  };

  if (!loaded || rows.length === 0) return null;
  return (
    <section className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4" data-testid="workbench-due-reminders">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <BellRing className="size-4 text-amber-600" />
          到期与逾期提醒（时区 {timeZone}）
        </div>
        <span className="text-xs text-muted-foreground">共 {rows.length} 项</span>
      </div>
      <ul className="flex flex-col gap-2">
        {rows.map((r) => (
          <ReminderRow key={r.item.id} row={r} onSnooze={(id, m) => void snooze(id, m)} />
        ))}
      </ul>
    </section>
  );
}
