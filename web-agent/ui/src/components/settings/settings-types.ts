export type SettingTab = 'general' | 'providers' | 'context' | 'memory' | 'rules' | 'security' | 'backup' | 'advanced';

export interface SettingsNavItem {
  key: SettingTab;
  label: string;
}
