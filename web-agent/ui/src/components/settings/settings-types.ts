export type SettingTab = 'general' | 'providers' | 'context' | 'memory' | 'rules' | 'security' | 'advanced';

export interface SettingsNavItem {
  key: SettingTab;
  label: string;
}
