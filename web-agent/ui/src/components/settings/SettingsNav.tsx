import { Fragment } from 'react';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { SettingsNavItem } from './settings-types';

const GROUPS: { label: string; items: SettingsNavItem[] }[] = [
  {
    label: '基础',
    items: [
      { key: 'general', label: '通用' },
      { key: 'providers', label: '模型与 Provider' },
      { key: 'context', label: '上下文管理' },
      { key: 'routing', label: '备用线路' },
    ],
  },
  {
    label: '个性',
    items: [
      { key: 'personas', label: '人设与提示词' },
      { key: 'rules', label: '用户规则' },
      { key: 'skills', label: '技能系统' },
    ],
  },
  {
    label: '系统',
    items: [{ key: 'advanced', label: '高级' }],
  },
];

export default function SettingsNav() {
  let order = 0;
  return (
    <nav aria-label="设置分类" className="settings-nav">
      <div className="settings-nav-head">
        <p className="settings-nav-title">配置目录</p>
        <p className="settings-nav-desc">按用途分格，逐项校准</p>
      </div>
      <TabsList variant="line" aria-label="设置分类" className="settings-nav-list">
        {GROUPS.map((group) => (
          <Fragment key={group.label}>
            <span className="settings-nav-group" aria-hidden="true">
              {group.label}
            </span>
            {group.items.map((item) => {
              order += 1;
              return (
                <TabsTrigger key={item.key} value={item.key} className="settings-nav-item">
                  <span className="settings-nav-index" aria-hidden="true">
                    {String(order).padStart(2, '0')}
                  </span>
                  <span>{item.label}</span>
                </TabsTrigger>
              );
            })}
          </Fragment>
        ))}
      </TabsList>
    </nav>
  );
}
