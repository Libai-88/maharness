import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { ChevronLeft, ChevronRight, Copy, Download } from 'lucide-react';
import { toast } from 'sonner';
import { day, markdown, shift, type Task } from '../../../../plugins/workbench/model';
import { download, useWorkbench } from './shared';
import { reviewSummary } from './workbench-utils';
import { Button } from '@/components/ui/button';
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

interface HeaderProps {
  range: string;
  offset: number;
  start: string;
  end: string;
  onRange: (range: string) => void;
  onOffset: (offset: number) => void;
}

function ReviewHeader({ range, offset, start, end, onRange, onOffset }: HeaderProps) {
  const { L } = useWorkbench();
  return (
    <div className="wb-review-bar">
      <ToggleGroup
        type="single"
        variant="outline"
        className="wb-review-toggle"
        value={range}
        onValueChange={(value) => {
          if (value) onRange(value);
        }}
      >
        <ToggleGroupItem value="week">{L('周复盘', 'Weekly')}</ToggleGroupItem>
        <ToggleGroupItem value="month">{L('月复盘', 'Monthly')}</ToggleGroupItem>
      </ToggleGroup>
      <div className="wb-period">
        <Button variant="outline" size="icon-sm" aria-label={L('上一周期', 'Previous period')} onClick={() => onOffset(offset - 1)}>
          <ChevronLeft aria-hidden />
        </Button>
        <span className="wb-period-range wb-mono">
          {start} – {end}
        </span>
        <Button variant="outline" size="icon-sm" aria-label={L('下一周期', 'Next period')} onClick={() => onOffset(offset + 1)}>
          <ChevronRight aria-hidden />
        </Button>
        <Button variant="ghost" size="sm" className="wb-period-now" onClick={() => onOffset(0)}>
          {L('本期', 'Current')}
        </Button>
      </div>
    </div>
  );
}

function ReviewGauges({ done, created, blocked, pomo }: { done: number; created: number; blocked: number; pomo: number }) {
  const { L } = useWorkbench();
  const items: [string, number][] = [
    [L('完成任务', 'Completed'), done],
    [L('新建任务', 'Created'), created],
    [L('受阻项目', 'Blocked projects'), blocked],
    [L('专注番茄', 'Pomodoros'), pomo],
  ];
  const tones = ['moss', 'slate', 'danger', 'amber'];
  return (
    <dl className="wb-readout-strip wb-review-gauges" aria-label={L('复盘读数', 'Review at a glance')}>
      {items.map(([label, value], index) => (
        <div className="wb-readout" data-tone={tones[index]} key={label}>
          <dt className="wb-readout-top">
            <span className="wb-readout-no" aria-hidden>
              {String(index + 1).padStart(2, '0')}
            </span>
            {label}
          </dt>
          <dd className="wb-readout-value">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ReviewBars({ points }: { points: { date: string; done: number; pomo: number }[] }) {
  const { L } = useWorkbench();
  return (
    <ChartContainer
      className="wb-chart h-64 w-full"
      config={{
        done: { label: L('完成任务', 'Completed tasks'), color: 'var(--wb-chart-done)' },
        pomo: { label: L('番茄', 'Pomodoros'), color: 'var(--wb-chart-pomo)' },
      }}
    >
      <BarChart accessibilityLayer data={points}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={24} />
        <YAxis allowDecimals={false} width={28} tickLine={false} axisLine={false} domain={[0, 'auto']} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Bar dataKey="done" fill="var(--color-done)" radius={3} />
        <Bar dataKey="pomo" fill="var(--color-pomo)" radius={3} />
      </BarChart>
    </ChartContainer>
  );
}

function ReviewChart({
  points,
  start,
  end,
  doneCount,
  pomo,
}: {
  points: { date: string; done: number; pomo: number }[];
  start: string;
  end: string;
  doneCount: number;
  pomo: number;
}) {
  const { L } = useWorkbench();
  return (
    <section className="wb-panel wb-review-chart">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              01
            </span>{' '}
            {L('完成与投入', 'Completion and focus')}
          </h3>
          <p className="wb-panel-desc wb-mono">
            {start} – {end}
          </p>
        </div>
        <div className="wb-chart-legend" aria-hidden>
          <span className="wb-legend-done">{L('完成', 'Done')}</span>
          <span className="wb-legend-pomo">{L('番茄', 'Pomo')}</span>
        </div>
      </header>
      <div className="wb-panel-body">
        <ReviewBars points={points} />
      </div>
      <footer className="wb-panel-foot wb-chart-foot">
        <span>
          {L('完成任务', 'Completed tasks')}: {doneCount}
        </span>
        <span>
          {L('番茄', 'Pomodoros')}: {pomo}
        </span>
      </footer>
    </section>
  );
}

function ProjectFocusTable({ done }: { done: Task[] }) {
  const { data, L } = useWorkbench();
  const rows = [...data.projects, { id: '', name: L('未关联', 'Unlinked') }].map((project) => {
    const tasks = done.filter((task) => task.pid === project.id);
    return { id: project.id, name: project.name, count: tasks.length, pomo: tasks.reduce((sum, task) => sum + task.pomo, 0) };
  });
  return (
    <section className="wb-panel wb-table-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              02
            </span>{' '}
            {L('项目投入', 'Project focus')}
          </h3>
          <p className="wb-panel-desc">{L('本周期完成任务与已记录番茄', 'Completed tasks and recorded pomodoros this period')}</p>
        </div>
      </header>
      <div className="wb-panel-body wb-table-body">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{L('项目', 'Project')}</TableHead>
              <TableHead className="text-right">{L('完成', 'Done')}</TableHead>
              <TableHead className="text-right">{L('番茄', 'Pomo')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>{row.name}</TableCell>
                <TableCell className="text-right tabular-nums">{row.count}</TableCell>
                <TableCell className="text-right tabular-nums">{row.pomo}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

function DailyLines({ start, end }: { start: string; end: string }) {
  const { data, L, english } = useWorkbench();
  const report = markdown(data, english, { start, end });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report);
      toast.success(L('报告已复制', 'Report copied'));
    } catch (error) {
      toast.error(String(error));
    }
  };
  const entries = Object.entries(data.diary)
    .filter(([date, content]) => content && date >= start && date <= end)
    .sort();
  return (
    <section className="wb-panel wb-diary-review">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              03
            </span>{' '}
            {L('每日一记', 'Daily lines')}
          </h3>
          <p className="wb-panel-desc wb-mono">
            {start} – {end}
          </p>
        </div>
      </header>
      <div className="wb-panel-body wb-lines-body">
        {entries.length ? (
          entries.map(([date, content]) => (
            <article className="wb-line-card" key={date}>
              <time className="wb-line-date wb-mono">{date}</time>
              <p className="wb-line-text">{content}</p>
            </article>
          ))
        ) : (
          <p className="wb-lines-empty">{L('本周期暂无每日一记', 'No daily lines in this period')}</p>
        )}
      </div>
      <footer className="wb-panel-foot wb-lines-foot">
        <Button variant="outline" size="sm" onClick={() => void copy()}>
          <Copy data-icon="inline-start" aria-hidden />
          {L('复制报告', 'Copy report')}
        </Button>
        <Button variant="outline" size="sm" onClick={() => download(report, `workbench-review-${start}.md`)}>
          <Download data-icon="inline-start" aria-hidden />
          {L('下载报告', 'Download report')}
        </Button>
      </footer>
    </section>
  );
}

function HistoryPanel() {
  const { data, L } = useWorkbench();
  const history = Array.from({ length: 119 }, (_, index) => {
    const date = shift(day(), index - 118);
    return { date, done: data.tasks.filter((task) => task.done && !!task.doneAt && day(new Date(task.doneAt)) === date).length };
  });
  return (
    <section className="wb-panel wb-history-panel">
      <header className="wb-panel-head">
        <div className="wb-panel-head-copy">
          <h3 className="wb-panel-title">
            <span className="wb-index" aria-hidden>
              04
            </span>{' '}
            {L('长期完成趋势', 'Completion history')}
          </h3>
          <p className="wb-panel-desc wb-mono">
            {history[0].date} – {day()}
          </p>
        </div>
      </header>
      <div className="wb-panel-body">
        <ChartContainer
          config={{ done: { label: L('完成任务', 'Completed tasks'), color: 'var(--wb-chart-done)' } }}
          className="wb-chart h-48 w-full"
        >
          <BarChart accessibilityLayer data={history}>
            <XAxis dataKey="date" tickFormatter={(value) => value.slice(5)} tickLine={false} axisLine={false} minTickGap={32} />
            <YAxis allowDecimals={false} width={28} tickLine={false} axisLine={false} domain={[0, 'auto']} />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Bar dataKey="done" fill="var(--color-done)" radius={2} />
          </BarChart>
        </ChartContainer>
      </div>
    </section>
  );
}

export function Review() {
  const { data } = useWorkbench();
  const [range, setRange] = useState('week');
  const [offset, setOffset] = useState(0);
  const summary = reviewSummary(data, range, offset);
  const { start, end, done, created, blocked, pomo, points } = summary;
  return (
    <div className="wb-review">
      <ReviewHeader
        range={range}
        offset={offset}
        start={start}
        end={end}
        onRange={(next) => {
          setRange(next);
          setOffset(0);
        }}
        onOffset={setOffset}
      />
      <ReviewGauges done={done.length} created={created.length} blocked={blocked} pomo={pomo} />
      <ReviewChart points={points} start={start} end={end} doneCount={done.length} pomo={pomo} />
      <div className="wb-review-grid">
        <ProjectFocusTable done={done} />
        <DailyLines start={start} end={end} />
      </div>
      <HistoryPanel />
    </div>
  );
}
