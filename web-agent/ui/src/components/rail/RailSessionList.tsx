/**
 * RailSessionList.tsx —— 目录脊的三段会话列表
 *
 * 空态 + 置顶 / 最近 / 归档三段切签；行交给 RailSessionItem。
 * 列表只装配分区，行的状态与回调集中在 Sidebar 建好的 ctx 里。
 */
import { AnimatePresence } from 'motion/react';
import type { Session } from '../../types';
import RailSection from './RailSection';
import RailSessionItem from './RailSessionItem';
import RailEmpty from './RailEmpty';
import type { RailRowContext } from './rail-row-context';
import type { RailGroups } from './rail-utils';

export default function RailSessionList({ sessions, groups, ctx }: { sessions: Session[]; groups: RailGroups; ctx: RailRowContext }) {
  const row = (session: Session) => <RailSessionItem key={session.id} session={session} ctx={ctx} />;

  return (
    <>
      {sessions.length === 0 ? <RailEmpty /> : null}
      {groups.pinned.length > 0 ? (
        <RailSection label="置顶" bucket="pinned" count={groups.pinned.length}>
          <AnimatePresence initial={false}>{groups.pinned.map(row)}</AnimatePresence>
        </RailSection>
      ) : null}
      {groups.recent.length > 0 ? (
        <RailSection label="最近" bucket="recent" count={groups.recent.length}>
          <AnimatePresence initial={false}>{groups.recent.map(row)}</AnimatePresence>
        </RailSection>
      ) : null}
      {groups.archived.length > 0 ? (
        <RailSection label="归档" bucket="archived" count={groups.archived.length}>
          <AnimatePresence initial={false}>{groups.archived.map(row)}</AnimatePresence>
        </RailSection>
      ) : null}
    </>
  );
}
