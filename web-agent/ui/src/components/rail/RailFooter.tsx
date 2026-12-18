/**
 * RailFooter.tsx —— 脊脚的值班栏与设置
 *
 * 左侧呼吸点是「有插件在跑」的值班灯，右侧版本号用等宽字；设置单独一行，
 * 上方一条发丝线把它和目录隔开。
 */
import { Settings } from 'lucide-react';

export default function RailFooter({
  pluginRunning,
  version,
  settingsOpen,
  onToggleSettings,
}: {
  pluginRunning: number;
  version: string;
  settingsOpen: boolean;
  onToggleSettings: () => void;
}) {
  return (
    <div className="ms-foot">
      <div className="ms-duty">
        <span className="ms-duty-dot" aria-hidden="true" />
        <span className="ms-duty-text">{pluginRunning} 个插件运行中</span>
        <span className="ms-duty-version">v{version}</span>
      </div>
      <button type="button" className="ms-foot-btn" data-active={settingsOpen} onClick={onToggleSettings}>
        <Settings size={16} aria-hidden="true" />
        设置
      </button>
    </div>
  );
}
