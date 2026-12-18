import { memo, useCallback, useEffect, useState } from 'react';
import type { Session } from '../types';
import type { WorkspaceInfo } from '../workspace-types';
import type { SessionSearchHit } from '../session-search-api';
import type { MainTab } from './sidebar-tabs';
import { APP_VERSION } from '../voice';
import { Sidebar as SidebarRoot, SidebarContent, SidebarFooter, SidebarHeader, SidebarRail, useSidebar } from '@/components/ui/sidebar';
import SessionSearch from './SessionSearch';
import SidebarLoadMore from './SidebarLoadMore';
import RailBrand from './rail/RailBrand';
import RailNav from './rail/RailNav';
import RailTools from './rail/RailTools';
import RailSection from './rail/RailSection';
import RailSessionRow from './rail/RailSessionRow';
import RailBatchBar from './rail/RailBatchBar';
import RailEmpty from './rail/RailEmpty';
import RailFooter from './rail/RailFooter';
import RailBatchFoot from './rail/RailBatchFoot';
import RailConfirm from './rail/RailConfirm';
import { useRailEdit } from './rail/use-rail-edit';
import { useRailSelect } from './rail/use-rail-select';
import { isUnread, railGroups } from './rail/rail-utils';
import './rail/rail-theme.css';

const READS_KEY = 'maharness-reads';

function loadReads(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(READS_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}

interface Props {
  projectPicker?: React.ReactNode;
  projectId?: string;
  projects?: WorkspaceInfo[];
  sessions: Session[];
  hasMoreSessions?: boolean;
  loadingMoreSessions?: boolean;
  onLoadMoreSessions?: () => void;
  activeId: string | null;
  activeTab: MainTab;
  onTab: (t: MainTab) => void;
  onSelect: (id: string) => void;
  onSelectSearchHit?: (hit: SessionSearchHit) => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
  onArchive: (id: string, archived: boolean) => void;
  onPin: (id: string, pinned: boolean) => void;
  onRename: (id: string, title: string) => void;
  onBatchDelete: (ids: string[]) => void;
  onBatchArchive: (ids: string[]) => void;
  settingsOpen: boolean;
  onToggleSettings: () => void;
  pluginRunning: number;
  streamingId?: string | null;
  version?: string;
}

export default memo(function Sidebar({
  projectPicker,
  projectId,
  projects,
  sessions,
  hasMoreSessions,
  loadingMoreSessions,
  onLoadMoreSessions,
  activeId,
  activeTab,
  onTab,
  onSelect,
  onSelectSearchHit,
  onCreate,
  onDelete,
  onArchive,
  onPin,
  onRename,
  onBatchDelete,
  onBatchArchive,
  settingsOpen,
  onToggleSettings,
  pluginRunning,
  streamingId,
  version,
}: Props) {
  const [reads, setReads] = useState<Record<string, number>>(loadReads);
  const { setOpenMobile } = useSidebar();
  const edit = useRailEdit(onRename);
  const desk = useRailSelect({ sessions, onBatchDelete, onBatchArchive, onDelete });
  const groups = railGroups(sessions);

  const markRead = useCallback((id: string | null) => {
    if (!id) return;
    setReads((previous) => {
      const next = { ...previous, [id]: Date.now() };
      try {
        localStorage.setItem(READS_KEY, JSON.stringify(next));
      } catch {
        // localStorage may be unavailable in privacy mode.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    markRead(activeId);
  }, [activeId, markRead]);

  const closeMobile = () => setOpenMobile(false);

  const pick = (session: Session) => {
    if (desk.managing) {
      desk.toggle(session.id);
      return;
    }
    markRead(session.id);
    onSelect(session.id);
    closeMobile();
  };

  const row = (session: Session) => (
    <RailSessionRow
      key={session.id}
      session={session}
      active={session.id === activeId}
      managing={desk.managing}
      selected={desk.selected.has(session.id)}
      unread={isUnread(session, { activeId, managing: desk.managing, reads })}
      typing={streamingId === session.id}
      editing={edit.editingId === session.id}
      draft={edit.draft}
      onDraft={edit.setDraft}
      onArm={edit.arm}
      onStartEdit={() => edit.start(session)}
      onCommit={edit.commit}
      onCancel={edit.cancel}
      onSelect={() => pick(session)}
      onToggleSelect={() => desk.toggle(session.id)}
      onPin={() => onPin(session.id, !session.pinned)}
      onArchive={() => onArchive(session.id, !session.archived)}
      onDelete={() => desk.askDelete(session)}
    />
  );

  return (
    <SidebarRoot collapsible="offcanvas" className="sidebar-surface ms-rail" data-managing={desk.managing}>
      <SidebarHeader className="ms-head">
        <RailBrand />
      </SidebarHeader>

      <SidebarContent className="ms-content">
        <RailNav
          activeTab={activeTab}
          settingsOpen={settingsOpen}
          onTab={(tab) => {
            onTab(tab);
            closeMobile();
          }}
        />
        <RailTools
          search={
            <SessionSearch
              projectId={projectId}
              projects={projects}
              onSelect={(hit) => (onSelectSearchHit ?? ((item) => onSelect(item.sessionId)))(hit)}
            />
          }
          project={projectPicker}
          managing={desk.managing}
          onCreate={() => {
            onCreate();
            closeMobile();
          }}
          onToggleManage={desk.managing ? desk.exit : desk.start}
        />
        {desk.managing ? (
          <RailBatchBar selectedCount={desk.selected.size} allSelected={desk.selection === 'all'} onToggleAll={desk.toggleAll} />
        ) : null}

        {sessions.length === 0 ? <RailEmpty /> : null}

        {groups.pinned.length > 0 ? (
          <RailSection label="置顶" bucket="pinned" count={groups.pinned.length}>
            {groups.pinned.map(row)}
          </RailSection>
        ) : null}
        {groups.recent.length > 0 ? (
          <RailSection label="最近" bucket="recent" count={groups.recent.length}>
            {groups.recent.map(row)}
          </RailSection>
        ) : null}
        {groups.archived.length > 0 ? (
          <RailSection label="归档" bucket="archived" count={groups.archived.length}>
            {groups.archived.map(row)}
          </RailSection>
        ) : null}

        {hasMoreSessions ? <SidebarLoadMore loading={loadingMoreSessions} onLoad={onLoadMoreSessions} /> : null}
      </SidebarContent>

      <SidebarFooter className="ms-foot-slot">
        {desk.managing ? (
          <div className="ms-foot">
            <RailBatchFoot
              selectedCount={desk.selected.size}
              onArchive={desk.batchArchive}
              onDelete={desk.batchDelete}
              onDone={desk.exit}
            />
          </div>
        ) : (
          <RailFooter
            pluginRunning={pluginRunning}
            version={version ?? APP_VERSION}
            settingsOpen={settingsOpen}
            onToggleSettings={() => {
              onToggleSettings();
              closeMobile();
            }}
          />
        )}
      </SidebarFooter>

      <RailConfirm state={desk.confirm} onClose={desk.closeConfirm} />
      <SidebarRail />
    </SidebarRoot>
  );
});
