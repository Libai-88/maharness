/**
 * RailTop.tsx —— 目录脊的上半段
 *
 * 入口牌 + 工具带 + 整理态全选条。三块原是 Sidebar 里连续的 JSX，
 * 抽出来让主组件只负责状态与装配，也把每个函数的长度压回 60 行内。
 */
import type { ReactNode } from 'react';
import type { MainTab } from '../sidebar-tabs';
import RailNav from './RailNav';
import RailTools from './RailTools';
import RailBatchBar from './RailBatchBar';

export default function RailTop({
  activeTab,
  settingsOpen,
  onTab,
  search,
  project,
  managing,
  onCreate,
  onToggleManage,
  selectedCount,
  allSelected,
  onToggleAll,
}: {
  activeTab: MainTab;
  settingsOpen: boolean;
  onTab: (tab: MainTab) => void;
  search: ReactNode;
  project?: ReactNode;
  managing: boolean;
  onCreate: () => void;
  onToggleManage: () => void;
  selectedCount: number;
  allSelected: boolean;
  onToggleAll: () => void;
}) {
  return (
    <>
      <RailNav activeTab={activeTab} settingsOpen={settingsOpen} onTab={onTab} />
      <RailTools search={search} project={project} managing={managing} onCreate={onCreate} onToggleManage={onToggleManage} />
      {managing ? <RailBatchBar selectedCount={selectedCount} allSelected={allSelected} onToggleAll={onToggleAll} /> : null}
    </>
  );
}
