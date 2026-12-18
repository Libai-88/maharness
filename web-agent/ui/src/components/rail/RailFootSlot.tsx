/**
 * RailFootSlot.tsx —— 脊脚的两种形态
 *
 * 值班栏（插件读数 + 版本 + 设置）与整理态动作条（归档 / 删除 / 完成）互斥；
 * 抽成独立组件，主组件只决定「现在是谁」。
 */
import RailFooter from './RailFooter';
import RailBatchFoot from './RailBatchFoot';

export default function RailFootSlot({
  managing,
  selectedCount,
  onBatchArchive,
  onBatchDelete,
  onDone,
  pluginRunning,
  version,
  settingsOpen,
  onToggleSettings,
}: {
  managing: boolean;
  selectedCount: number;
  onBatchArchive: () => void;
  onBatchDelete: () => void;
  onDone: () => void;
  pluginRunning: number;
  version: string;
  settingsOpen: boolean;
  onToggleSettings: () => void;
}) {
  if (managing) {
    return (
      <div className="ms-foot">
        <RailBatchFoot selectedCount={selectedCount} onArchive={onBatchArchive} onDelete={onBatchDelete} onDone={onDone} />
      </div>
    );
  }
  return <RailFooter pluginRunning={pluginRunning} version={version} settingsOpen={settingsOpen} onToggleSettings={onToggleSettings} />;
}
