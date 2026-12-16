/**
 * ui/src/components/SettingsSkillsSection.tsx —— 设置页“技能系统”标签内容
 *
 * 从 SettingsView 拆出，避免设置页主文件继续越过行数预算。
 */
import { TabsContent } from '@/components/ui/tabs';
import { SettingsHeading } from './settings-common';
import SkillsView from './SkillsView';

export default function SettingsSkillsSection({ workspace }: { workspace?: { id?: string; name?: string } }) {
  return (
    <TabsContent value="skills" className="settings-panel settings-skills">
      <SettingsHeading
        index="07"
        title="技能系统"
        description={
          workspace?.name ? `工作区 ${workspace.name} 可用的技能，以及全局已安装技能。` : '查看已安装技能、来源与可调用的工作流。'
        }
      />
      <SkillsView workspaceId={workspace?.id} workspaceName={workspace?.name} />
    </TabsContent>
  );
}
