/**
 * RailTopSlot.tsx —— 入口牌 / 工具带 / 全选条的装配
 *
 * 搜索框节点与三个延迟动作（切页、新建、设置）在这里落地，
 * RailShell 因此只保留骨架，函数长度回到 60 行内。
 */
import SessionSearch from '../SessionSearch';
import RailTop from './RailTop';
import type { SidebarProps } from './rail-props';
import type { useRailSelect } from './use-rail-select';

export default function RailTopSlot(
  props: Pick<
    SidebarProps,
    'projectPicker' | 'projectId' | 'projects' | 'activeTab' | 'settingsOpen' | 'onTab' | 'onCreate' | 'onSelect' | 'onSelectSearchHit'
  > & { desk: ReturnType<typeof useRailSelect>; closeMobile: () => void },
) {
  return (
    <RailTop
      activeTab={props.activeTab}
      settingsOpen={props.settingsOpen}
      onTab={(tab) => {
        props.onTab(tab);
        props.closeMobile();
      }}
      search={
        <SessionSearch
          projectId={props.projectId}
          projects={props.projects}
          onSelect={(hit) => (props.onSelectSearchHit ?? ((item) => props.onSelect(item.sessionId)))(hit)}
        />
      }
      project={props.projectPicker}
      managing={props.desk.managing}
      onCreate={() => {
        props.onCreate();
        props.closeMobile();
      }}
      onToggleManage={props.desk.managing ? props.desk.exit : props.desk.start}
      selectedCount={props.desk.selected.size}
      allSelected={props.desk.selection === 'all'}
      onToggleAll={props.desk.toggleAll}
    />
  );
}
