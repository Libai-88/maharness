// ui/src/components/SettingsView.tsx —— 设置面板「工作间」：配置索引 + 各分类校准单
import { useState } from 'react';
import type { Brand, Theme } from '../app-shell';
import type { PluginNavItem, ProviderInfo } from '../types';
import { useIsMobile } from '@/hooks/use-mobile';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import PersonaPanel from './PersonaPanel';
import SettingsRulesSection from './SettingsRulesSection';
import SettingsSkillsSection from './SettingsSkillsSection';
import { SettingsHeading } from './settings-common';
import AdvancedSection from './settings/AdvancedSection';
import BackupCenterSection from './backup-center/BackupCenterSection';
import ContextSection from './settings/ContextSection';
import SecurityCenterSection from './security-center/SecurityCenterSection';
import ObservabilitySection from './observability/ObservabilitySection';
import McpAdminSection from './mcp-admin/McpAdminSection';
import { GeneralTab } from './settings/GeneralTab';
import MemorySection from './settings/memory/MemorySection';
import ProvidersTab from './settings/ProvidersTab';
import SettingsNav from './settings/SettingsNav';
import type { SettingTab } from './settings/settings-types';
import './settings/settings-theme.css';

interface Props {
  skillsWorkspace?: { id?: string; name?: string };
  onStartTask?: () => void;
  onOpenPlugins?: () => void;
  onOpenRuns?: () => void;
  onOpenStats?: () => void;
  pluginNav?: PluginNavItem[];
  onOpenPluginNav?: (key: string) => void;
  providers: ProviderInfo[];
  onChanged: () => void;
  theme: Theme;
  onThemeChange: (t: Theme) => void;
  brand: Brand;
  onBrandChange: (b: Brand) => void;
}

type PanelsProps = Omit<Props, 'onOpenPluginNav' | 'pluginNav'> & {
  pluginNav: PluginNavItem[];
  onOpenPluginNav?: (key: string) => void;
  onModels: () => void;
};

function SettingsPanels(props: PanelsProps) {
  return (
    <ScrollArea className="settings-scroll min-h-0 min-w-0 flex-1">
      <div className="settings-content">
        <TabsContent value="general" className="settings-panel">
          <GeneralTab
            providers={props.providers}
            onModels={props.onModels}
            onChanged={props.onChanged}
            onStart={props.onStartTask}
            theme={props.theme}
            onThemeChange={props.onThemeChange}
            brand={props.brand}
            onBrandChange={props.onBrandChange}
          />
        </TabsContent>
        <TabsContent value="providers" className="settings-panel">
          <ProvidersTab providers={props.providers} onChanged={props.onChanged} />
        </TabsContent>
        <TabsContent value="context" className="settings-panel">
          <ContextSection />
        </TabsContent>
        <TabsContent value="memory" className="settings-panel">
          <MemorySection />
        </TabsContent>
        <TabsContent value="rules" className="settings-panel">
          <SettingsHeading index="05" title="规则与技能" description="人设、项目规则与技能都随工作区自动生效。" />
          <PersonaPanel />
          <SettingsRulesSection />
          <SettingsSkillsSection workspace={props.skillsWorkspace} />
        </TabsContent>
        <TabsContent value="mcp" className="settings-panel">
          <McpAdminSection />
        </TabsContent>
        <TabsContent value="security" className="settings-panel">
          <SecurityCenterSection />
        </TabsContent>
        <TabsContent value="observability" className="settings-panel">
          <ObservabilitySection />
        </TabsContent>
        <TabsContent value="backup" className="settings-panel">
          <BackupCenterSection />
        </TabsContent>
        <TabsContent value="advanced" className="settings-panel">
          <AdvancedSection
            onOpenPlugins={props.onOpenPlugins}
            onOpenRuns={props.onOpenRuns}
            onOpenStats={props.onOpenStats}
            pluginNav={props.pluginNav}
            onOpenPluginNav={props.onOpenPluginNav}
          />
        </TabsContent>
      </div>
    </ScrollArea>
  );
}

export default function SettingsView({ pluginNav = [], ...props }: Props) {
  const [tab, setTab] = useState<SettingTab>('general');
  const mobile = useIsMobile();
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => setTab(value as SettingTab)}
      orientation={mobile ? 'horizontal' : 'vertical'}
      className="settings-clear min-h-0 min-w-0 flex-1 gap-0"
    >
      <SettingsNav />
      <SettingsPanels {...props} pluginNav={pluginNav} onModels={() => setTab('providers')} />
    </Tabs>
  );
}
