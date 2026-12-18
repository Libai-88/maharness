/**
 * rail-props.ts —— 目录脊对外的入参契约
 *
 * 与旧 Sidebar 的 props 完全一致；抽到这里是为了让 Sidebar 与 RailShell
 * 共用同一份类型，也避免主组件里再嵌一段 25 行的行内类型。
 */
import type { ReactNode } from 'react';
import type { Session } from '../../types';
import type { WorkspaceInfo } from '../../workspace-types';
import type { SessionSearchHit } from '../../session-search-api';
import type { MainTab } from '../sidebar-tabs';

export interface SidebarProps {
  projectPicker?: ReactNode;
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
