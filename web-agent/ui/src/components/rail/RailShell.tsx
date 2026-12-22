/**
 * RailShell.tsx —— 目录脊的外壳
 *
 * 脊头 / 入口与工具带 / 三段目录 / 脊脚 / 确认弹窗的装配全在这里；
 * Sidebar 只保留状态（已读、重命名、批选）与选中逻辑，函数长度各自守住 60 行。
 */
import { APP_VERSION } from '../../voice';
import { Sidebar as SidebarRoot, SidebarContent, SidebarFooter, SidebarHeader, SidebarRail } from '@/components/ui/sidebar';
import SidebarLoadMore from '../SidebarLoadMore';
import RailBrand from './RailBrand';
import RailTopSlot from './RailTopSlot';
import RailSessionList from './RailSessionList';
import RailFootSlot from './RailFootSlot';
import RailConfirm from './RailConfirm';
import type { SidebarProps } from './rail-props';
import type { RailRowContext } from './rail-row-context';
import type { useRailEdit } from './use-rail-edit';
import type { useRailSelect } from './use-rail-select';
import type { RailGroups } from './rail-utils';

export default function RailShell(
  props: SidebarProps & {
    desk: ReturnType<typeof useRailSelect>;
    edit: ReturnType<typeof useRailEdit>;
    groups: RailGroups;
    ctx: RailRowContext;
    closeMobile: () => void;
    attentionCount: number;
    attentionOnly: boolean;
    onToggleAttention: () => void;
  },
) {
  return (
    <SidebarRoot collapsible="offcanvas" className="sidebar-surface ms-rail" data-managing={props.desk.managing}>
      <SidebarHeader className="ms-head">
        <RailBrand />
      </SidebarHeader>

      <SidebarContent className="ms-content">
        <RailTopSlot {...props} />
        <RailSessionList
          sessions={props.sessions}
          groups={props.groups}
          ctx={props.ctx}
          attentionCount={props.attentionCount}
          attentionOnly={props.attentionOnly}
          onToggleAttention={props.onToggleAttention}
        />
        {props.hasMoreSessions ? <SidebarLoadMore loading={props.loadingMoreSessions} onLoad={props.onLoadMoreSessions} /> : null}
      </SidebarContent>

      <SidebarFooter className="ms-foot-slot">
        <RailFootSlot
          managing={props.desk.managing}
          selectedCount={props.desk.selected.size}
          onBatchArchive={props.desk.batchArchive}
          onBatchDelete={props.desk.batchDelete}
          onDone={props.desk.exit}
          pluginRunning={props.pluginRunning}
          version={props.version ?? APP_VERSION}
          settingsOpen={props.settingsOpen}
          onToggleSettings={() => {
            props.onToggleSettings();
            props.closeMobile();
          }}
        />
      </SidebarFooter>

      <RailConfirm state={props.desk.confirm} onClose={props.desk.closeConfirm} />
      <SidebarRail />
    </SidebarRoot>
  );
}
