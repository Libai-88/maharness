// ui/src/components/SettingsView.tsx —— 设置面板「工作间」：配置索引 + 各分类校准单
import { useState } from 'react';
import type { Brand, Theme } from '../app-shell';
import type { PluginNavItem, ProviderInfo } from '../types';
import { useIsMobile } from '@/hooks/use-mobile';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import PersonaPanel from './PersonaPanel';
import ProvidersSection from './SettingsProviders';
import SettingsRulesSection from './SettingsRulesSection';
import SettingsSkillsSection from './SettingsSkillsSection';
import { SettingsHeading } from './settings-common';
import AdvancedSection from './settings/AdvancedSection';
import ContextSection from './settings/ContextSection';
import { GeneralTab } from './settings/GeneralTab';
import RoutingSection from './settings/RoutingSection';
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

export default function SettingsView({
  skillsWorkspace,
  providers,
  onChanged,
  theme,
  onThemeChange,
  brand,
  onBrandChange,
  onStartTask,
  onOpenPlugins,
  onOpenRuns,
  onOpenStats,
  pluginNav = [],
  onOpenPluginNav,
}: Props) {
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
      <ScrollArea className="settings-scroll min-h-0 min-w-0 flex-1">
        <div className="settings-content">
          <TabsContent value="general" className="settings-panel">
            <GeneralTab
              providers={providers}
              onModels={() => setTab('providers')}
              onChanged={onChanged}
              onStart={onStartTask}
              theme={theme}
              onThemeChange={onThemeChange}
              brand={brand}
              onBrandChange={onBrandChange}
            />
          </TabsContent>
          <TabsContent value="providers" className="settings-panel">
            <ProvidersSection providers={providers} onChanged={onChanged} />
            <RoutingSection providers={providers} />
          </TabsContent>
          <TabsContent value="context" className="settings-panel">
            <ContextSection />
          </TabsContent>
          <TabsContent value="rules" className="settings-panel">
            <SettingsHeading index="04" title="规则与技能" description="人设、项目规则与技能都随工作区自动生效。" />
            <PersonaPanel />
            <SettingsRulesSection />
            <SettingsSkillsSection workspace={skillsWorkspace} />
          </TabsContent>
          <TabsContent value="advanced" className="settings-panel">
            <AdvancedSection
              onOpenPlugins={onOpenPlugins}
              onOpenRuns={onOpenRuns}
              onOpenStats={onOpenStats}
              pluginNav={pluginNav}
              onOpenPluginNav={onOpenPluginNav}
            />
          </TabsContent>
        </div>
      </ScrollArea>
    </Tabs>
  );
}
