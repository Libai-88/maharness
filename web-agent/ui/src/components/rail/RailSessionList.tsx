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

export default function RailSessionList({
  sessions,
  groups,
  ctx,
  attentionCount,
  attentionOnly,
  onToggleAttention,
}: {
  sessions: Session[];
  groups: RailGroups;
  ctx: RailRowContext;
  attentionCount: number;
  attentionOnly: boolean;
  onToggleAttention: () => void;
}) {
  const row = (session: Session) => <RailSessionItem key={session.id} session={session} ctx={ctx} />;

  return (
    <>
      {attentionCount > 0 || attentionOnly ? (
        <button
          type="button"
          className="ms-attention-filter"
          data-active={attentionOnly}
          aria-pressed={attentionOnly}
          onClick={onToggleAttention}
          title={attentionOnly ? '显示全部会话' : '只看等待审批或需要检查的会话'}
        >
          <span className="ms-attention-filter-dot" aria-hidden="true" />
          需要我处理 {attentionCount}
          {attentionOnly ? ' · 只看这些' : ''}
        </button>
      ) : null}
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
