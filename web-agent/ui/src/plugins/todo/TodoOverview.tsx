import type { ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';
import RunFiles from '../../components/RunFiles';
import type { Material } from '../../material-api';
import type { Row } from './types';
import { activeAttempt, matchesFilter, recentResultItems } from './todo-utils';

function OverviewSection({
  tone,
  label,
  title,
  count,
  empty,
  children,
}: {
  tone: 'today' | 'running' | 'recent';
  label: string;
  title: string;
  count: number;
  empty: string;
  children: ReactNode;
}) {
  return (
    <section className={`todo-section todo-section--${tone}`} aria-label={label}>
      <div className="todo-section-head">
        <span className="todo-section-mark" aria-hidden="true" />
        <h2>{title}</h2>
        <span className="todo-section-count" aria-hidden="true">
          {count} 件
        </span>
      </div>
      {children}
      {count === 0 && <p className="todo-section-empty">{empty}</p>}
    </section>
  );
}

export default function TodoOverview({
  items,
  renderCard,
  onView,
}: {
  items: Row[];
  renderCard: (item: Row) => ReactNode;
  onView: (material: Material) => void;
}) {
  const todayItems = items.filter((item) => matchesFilter(item, 'today'));
  const running = items.filter((item) => !!activeAttempt(item));
  const recent = recentResultItems(items);
  return (
    <div className="todo-overview">
      <OverviewSection tone="today" label="今日事项" title="今日及逾期事项" count={todayItems.length} empty="暂无今日事项">
        <AnimatePresence initial={false}>{todayItems.map(renderCard)}</AnimatePresence>
      </OverviewSection>
      <OverviewSection tone="running" label="正在执行" title="正在执行" count={running.length} empty="暂无执行中的事项">
        <AnimatePresence initial={false}>{running.map(renderCard)}</AnimatePresence>
      </OverviewSection>
      <OverviewSection tone="recent" label="最近结果" title="最近结果与待确认事项" count={recent.length} empty="暂无最近结果">
        <AnimatePresence initial={false}>
          {recent.map((item) => (
            <div key={item.id} className="todo-result-row">
              {renderCard(item)}
              {item.executionSessionId && (
                <div className="todo-result-files">
                  <RunFiles sessionId={item.executionSessionId} revision={item.attempts[0]?.run?.updatedAt} onOpen={onView} />
                </div>
              )}
            </div>
          ))}
        </AnimatePresence>
      </OverviewSection>
    </div>
  );
}
