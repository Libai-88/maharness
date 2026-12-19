/**
 * RailNav.tsx —— 四个工作区入口
 *
 * 行高 32px、图标 16px；当前项靠左缘苔绿竖条 + 浅苔绿洗底 + 右缘页签凸起识别，
 * 不再用旧品牌金渐变。装饰序号与页签都 aria-hidden，可访问名仍是「会话/文件/工作台/自动化」。
 */
import { m } from 'motion/react';
import { SPRING_SETTLE } from '../../motion/tokens';
import { BUILTIN_TABS, type MainTab } from '../sidebar-tabs';

export default function RailNav({
  activeTab,
  settingsOpen,
  onTab,
}: {
  activeTab: MainTab;
  settingsOpen: boolean;
  onTab: (tab: MainTab) => void;
}) {
  return (
    <nav className="ms-nav" aria-label="工作区">
      <div className="ms-cut" data-bucket="workspace">
        <span className="ms-cut-label">工作区</span>
        <span className="ms-cut-line" aria-hidden="true" />
      </div>
      <ul className="ms-nav-list">
        {BUILTIN_TABS.map((tab) => {
          const active = activeTab === tab.key && !settingsOpen;
          return (
            <li key={tab.key}>
              <button type="button" className="ms-nav-item" data-active={active} onClick={() => onTab(tab.key)}>
                <span className="ms-nav-icon" aria-hidden="true">
                  {tab.icon}
                </span>
                <span className="ms-nav-label">{tab.label}</span>
                {active ? (
                  <m.span
                    layoutId="rail-nav-tab"
                    data-motion="rail-nav-tab"
                    className="ms-nav-tab"
                    aria-hidden="true"
                    transition={SPRING_SETTLE}
                  />
                ) : (
                  <span className="ms-nav-tab" aria-hidden="true" />
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
