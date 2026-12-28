import type { ReactNode } from 'react';
import { Activity, Coins, Plug, Puzzle } from 'lucide-react';
import { toast } from 'sonner';
import { metaApi } from '../../api';
import type { PluginNavItem } from '../../types';
import DocumentSettings from '../DocumentSettings';
import ExperienceSettings from '../ExperienceSettings';
import LspServersPanel from '../code-intel/LspServersPanel';
import { SettingsHeading } from '../settings-common';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldTitle } from '@/components/ui/field';

const AUDIT_ROWS: [string, string, string][] = [
  ['traces', 'JSONL 审计日志', 'data/traces'],
  ['db', '数据存储', 'data/agent.db'],
  ['sandbox', '沙箱根目录', '文件工具与文件 API 的可访问范围'],
  ['config', '用户配置', 'config.json'],
];

function SegmentHeading({ index, title, note }: { index: string; title: string; note: string }) {
  return (
    <div className="settings-segment-head">
      <span className="settings-segment-index">{index}</span>
      <h2 className="settings-segment-title">{title}</h2>
      <span className="settings-segment-rule" aria-hidden="true" />
      <span className="settings-segment-note">{note}</span>
    </div>
  );
}

function EntryTile({ name, desc, icon, onClick }: { name: string; desc: string; icon: ReactNode; onClick?: () => void }) {
  return (
    <Button variant="outline" className="settings-entry-tile" onClick={onClick}>
      <span className="settings-entry-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="settings-entry-copy">
        <span className="settings-entry-name">{name}</span>
        <span className="settings-entry-desc" aria-hidden="true">
          {desc}
        </span>
      </span>
    </Button>
  );
}

function ExtensionTiles({
  onOpenPlugins,
  pluginNav,
  onOpenPluginNav,
  onOpenRuns,
  onOpenStats,
}: {
  onOpenPlugins?: () => void;
  pluginNav: PluginNavItem[];
  onOpenPluginNav?: (key: string) => void;
  onOpenRuns?: () => void;
  onOpenStats?: () => void;
}) {
  const plugins = pluginNav.filter((item) => item.pluginId !== 'workbench');
  return (
    <Card className="settings-card settings-entry-card">
      <CardContent className="settings-entry-grid">
        <EntryTile name="插件管理" desc="查看、启用或移除已装插件" icon={<Puzzle />} onClick={onOpenPlugins} />
        {plugins.map((item) => (
          <EntryTile
            key={item.key}
            name={`${item.pluginName} · ${item.label}`}
            desc="打开插件页面"
            icon={<Plug />}
            onClick={() => onOpenPluginNav?.(item.key)}
          />
        ))}
        <EntryTile name="运行记录" desc="执行轨迹、验收与诊断" icon={<Activity />} onClick={onOpenRuns} />
        <EntryTile name="缓存与成本" desc="缓存收益与模型花费" icon={<Coins />} onClick={onOpenStats} />
      </CardContent>
    </Card>
  );
}

function AuditStorageCard() {
  return (
    <Card className="settings-card settings-audit-card">
      <CardHeader>
        <CardTitle>审计与存储</CardTitle>
        <CardDescription>打开本地数据、配置及工作区。</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          {AUDIT_ROWS.map(([kind, label, description]) => (
            <Field key={kind} orientation="horizontal" className="settings-audit-row">
              <FieldContent>
                <FieldTitle>{label}</FieldTitle>
                <FieldDescription>
                  {/^[\w./-]+$/.test(description) ? <code className="settings-audit-path">{description}</code> : description}
                </FieldDescription>
              </FieldContent>
              <Button
                variant="outline"
                size="sm"
                aria-label={`打开${label}`}
                onClick={() => {
                  void metaApi.open(kind).catch((error) => toast.error(String(error)));
                }}
              >
                打开
              </Button>
            </Field>
          ))}
        </FieldGroup>
      </CardContent>
    </Card>
  );
}

interface AdvancedProps {
  onOpenPlugins?: () => void;
  onOpenRuns?: () => void;
  onOpenStats?: () => void;
  pluginNav?: PluginNavItem[];
  onOpenPluginNav?: (key: string) => void;
}

export default function AdvancedSection({ onOpenPlugins, onOpenRuns, onOpenStats, pluginNav = [], onOpenPluginNav }: AdvancedProps) {
  return (
    <div className="settings-advanced flex flex-col gap-5">
      <SettingsHeading index="10" title="高级" description="执行复盘、文件处理、本地存储与代码智能。" />
      <section className="settings-segment">
        <SegmentHeading index="01" title="运行与复盘" note="复盘入口与最近状态" />
        <ExperienceSettings onOpenRuns={onOpenRuns} />
      </section>
      <section className="settings-segment">
        <SegmentHeading index="02" title="扩展入口" note="插件页面、记录与成本" />
        <ExtensionTiles
          onOpenPlugins={onOpenPlugins}
          pluginNav={pluginNav}
          onOpenPluginNav={onOpenPluginNav}
          onOpenRuns={onOpenRuns}
          onOpenStats={onOpenStats}
        />
      </section>
      <section className="settings-segment">
        <SegmentHeading index="03" title="文件与本地数据" note="OCR 引擎与本地存储位置" />
        <DocumentSettings mode="config" />
        <AuditStorageCard />
      </section>
      <section className="settings-segment">
        <SegmentHeading index="04" title="代码智能" note="Language Server 配置与握手诊断" />
        <LspServersPanel />
      </section>
    </div>
  );
}
