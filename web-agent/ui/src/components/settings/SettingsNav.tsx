import { Fragment } from 'react';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { SettingsNavItem } from './settings-types';

const GROUPS: { label: string; items: SettingsNavItem[] }[] = [
  {
    label: '日常',
    items: [
      { key: 'general', label: '通用' },
      { key: 'providers', label: '模型' },
      { key: 'context', label: '对话与上下文' },
      { key: 'memory', label: '记忆' },
    ],
  },
  {
    label: '扩展',
    items: [
      { key: 'rules', label: '规则与技能' },
      { key: 'mcp', label: 'MCP 服务' },
    ],
  },
  {
    label: '系统',
    items: [
      { key: 'security', label: '权限与审计' },
      { key: 'observability', label: '观测与成本' },
      { key: 'backup', label: '备份与恢复' },
      { key: 'advanced', label: '高级' },
    ],
  },
];

export default function SettingsNav() {
  let order = 0;
  return (
    <nav aria-label="设置分类" className="settings-nav">
      <div className="settings-nav-head">
        <p className="settings-nav-title">配置目录</p>
        <p className="settings-nav-desc">常用在前，进阶在后</p>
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
