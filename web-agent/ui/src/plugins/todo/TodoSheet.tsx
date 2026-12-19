import type { FormEvent, ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type { Material } from '../../material-api';
import TodoEmpty from './TodoEmpty';
import TodoFilterTabs from './TodoFilterTabs';
import TodoHeader from './TodoHeader';
import TodoOverview from './TodoOverview';
import TodoQuickAdd from './TodoQuickAdd';
import TodoSkeleton from './TodoSkeleton';
import type { Row } from './types';
import { filterCounts, filterItems, todoStats, type TodoFilter } from './todo-utils';

export default function TodoSheet({
  overview,
  items,
  loaded,
  error,
  busy,
  filter,
  setFilter,
  quick,
  setQuick,
  add,
  renderCard,
  onView,
  onRefresh,
  onHistory,
}: {
  overview: boolean;
  items: Row[];
  loaded: boolean;
  error: string;
  busy: boolean;
  filter: TodoFilter;
  setFilter: (filter: TodoFilter) => void;
  quick: string;
  setQuick: (value: string) => void;
  add: (event: FormEvent) => void;
  renderCard: (item: Row) => ReactNode;
  onView: (material: Material) => void;
  onRefresh: () => void;
  onHistory: () => void;
}) {
  const now = new Date();
  const counts = filterCounts(items, now);
  const rows = filterItems(items, filter, now);
  const stats = todoStats(overview, items, counts);
  return (
    <div className="todo-sheet">
      <TodoHeader overview={overview} loaded={loaded} stats={stats} onRefresh={onRefresh} onHistory={onHistory} />
      {error && (
        <Alert variant="destructive" className="todo-error">
          <AlertTitle>读取失败</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <TodoQuickAdd quick={quick} setQuick={setQuick} loaded={loaded} busy={busy} onSubmit={add} />
      {!overview && <TodoFilterTabs filter={filter} counts={counts} loaded={loaded} onChange={setFilter} />}
      {!loaded && !error && <TodoSkeleton />}
      {loaded && overview && <TodoOverview items={items} renderCard={renderCard} onView={onView} />}
      {loaded &&
        !overview &&
        (rows.length > 0 ? (
          <div className="todo-entries">
            <AnimatePresence initial={false}>{rows.map(renderCard)}</AnimatePresence>
          </div>
        ) : (
          <TodoEmpty text="暂无事项，先记一件想做的事吧" />
        ))}
    </div>
  );
}
