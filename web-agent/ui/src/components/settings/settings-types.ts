export type SettingTab = 'general' | 'providers' | 'context' | 'memory' | 'rules' | 'mcp' | 'security' | 'backup' | 'advanced';

export interface SettingsNavItem {
  key: SettingTab;
  label: string;
}
